import { createHmac } from "node:crypto";
import type {
  ChannelAdapterContext,
  InboundFile,
  OutboundMessage,
  WebhookAdapter,
  WebhookRequest,
  WebhookResult,
} from "../types.ts";
import { chunkText, downloadBytes, headerValue, httpJson, mimeFor, safeName, safeEqual } from "../util.ts";
import { createLogger } from "../../util/logger.ts";

const log = createLogger("channel-whatsapp");

function apiBase(): string {
  return (process.env.MISTGRAM_WHATSAPP_API ?? "https://graph.facebook.com").replace(/\/+$/, "");
}

interface WhatsAppMedia {
  id?: string;
  mime_type?: string;
  filename?: string;
  caption?: string;
  voice?: boolean;
}

interface WhatsAppMessage {
  id?: string;
  from?: string;
  type?: string;
  text?: { body?: string };
  image?: WhatsAppMedia;
  document?: WhatsAppMedia;
  audio?: WhatsAppMedia;
  voice?: WhatsAppMedia;
  video?: WhatsAppMedia;
  sticker?: WhatsAppMedia;
}

interface WhatsAppPayload {
  entry?: {
    changes?: {
      value?: {
        messages?: WhatsAppMessage[];
        contacts?: { wa_id?: string; profile?: { name?: string } }[];
      };
    }[];
  }[];
}

/**
 * WhatsApp Cloud API adapter.
 *
 * Meta pushes messages to a webhook, so the channel needs a public HTTPS URL. Outbound text and
 * media use the Graph API. The verify token protects the subscription; the app secret (optional)
 * adds an HMAC check over the raw webhook body.
 */
export class WhatsAppAdapter implements WebhookAdapter {
  private phoneNumberId: string;
  private accessToken: string;
  private verifyToken: string;
  private appSecret: string;
  private version: string;
  private context: ChannelAdapterContext | null = null;
  private seen = new Set<string>();

  constructor(config: Record<string, unknown>) {
    this.phoneNumberId = String(config.phoneNumberId ?? "").trim();
    this.accessToken = String(config.accessToken ?? "").trim();
    this.verifyToken = String(config.verifyToken ?? "").trim();
    this.appSecret = String(config.appSecret ?? "").trim();
    this.version = String(config.graphVersion ?? "").trim() || "v21.0";
  }

  private url(path: string): string {
    return `${apiBase()}/${this.version}/${this.phoneNumberId}${path}`;
  }

  private headers(): Record<string, string> {
    return { authorization: `Bearer ${this.accessToken}`, "content-type": "application/json" };
  }

  async start(context: ChannelAdapterContext): Promise<void> {
    this.context = context;
    context.setStatus("connecting", "Validating the access token");
    const result = await httpJson<{ display_phone_number?: string; verified_name?: string; error?: { message?: string } }>(
      `${apiBase()}/${this.version}/${this.phoneNumberId}?fields=display_phone_number,verified_name`,
      { headers: { authorization: `Bearer ${this.accessToken}` } },
      20_000,
    );
    if (result.error) throw new Error(result.error.message ?? "WhatsApp rejected the credentials");
    context.setStatus(
      "connected",
      result.display_phone_number ? `${result.display_phone_number}${result.verified_name ? ` · ${result.verified_name}` : ""}` : "Webhook ready",
    );
  }

  async stop(): Promise<void> {
    this.context = null;
  }

  async send(message: OutboundMessage): Promise<void> {
    for (const chunk of chunkText(message.text, 3_900)) {
      await httpJson(this.url("/messages"), {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: message.conversationId,
          type: "text",
          text: { preview_url: false, body: chunk },
        }),
      });
    }
    for (const file of message.files) {
      await this.sendFile(message.conversationId, file.path, file.name, file.mime);
    }
  }

  private async sendFile(to: string, path: string, name: string, mime: string): Promise<void> {
    const { readFile } = await import("node:fs/promises");
    const bytes = await readFile(path);
    const type = mime || mimeFor(path);
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("file", new Blob([bytes], { type }), safeName(name));
    const uploaded = await httpJson<{ id?: string; error?: { message?: string } }>(this.url("/media"), {
      method: "POST",
      headers: { authorization: `Bearer ${this.accessToken}` },
      body: form,
    }, 120_000);
    if (!uploaded.id) throw new Error(uploaded.error?.message ?? "WhatsApp media upload failed");

    const mediaType = type.startsWith("image/")
      ? "image"
      : type.startsWith("audio/")
        ? "audio"
        : type.startsWith("video/")
          ? "video"
          : "document";
    const payload: Record<string, unknown> = {
      messaging_product: "whatsapp",
      to,
      type: mediaType,
      [mediaType]: { id: uploaded.id, ...(mediaType === "document" ? { filename: safeName(name) } : {}) },
    };
    await httpJson(this.url("/messages"), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(payload),
    });
  }

  async handleWebhook(request: WebhookRequest): Promise<WebhookResult> {
    if (request.method === "GET") {
      const mode = request.query["hub.mode"];
      const token = request.query["hub.verify_token"];
      const challenge = request.query["hub.challenge"] ?? "";
      if (mode === "subscribe" && token && safeEqual(token, this.verifyToken)) {
        return { status: 200, body: challenge, contentType: "text/plain" };
      }
      return { status: 403, body: "Verification failed", contentType: "text/plain" };
    }

    if (this.appSecret) {
      const signature = headerValue(request.headers, "x-hub-signature-256") ?? "";
      const expected = `sha256=${createHmac("sha256", this.appSecret).update(request.rawBody).digest("hex")}`;
      if (!signature || !safeEqual(signature, expected)) {
        return { status: 401, body: "Invalid signature", contentType: "text/plain" };
      }
    }

    let payload: WhatsAppPayload;
    try {
      payload = JSON.parse(request.rawBody) as WhatsAppPayload;
    } catch {
      return { status: 400, body: "Invalid JSON", contentType: "text/plain" };
    }

    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value;
        const name = value?.contacts?.[0]?.profile?.name ?? null;
        for (const message of value?.messages ?? []) {
          if (!message.from) continue;
          if (message.id && this.seen.has(message.id)) continue;
          if (message.id) {
            this.seen.add(message.id);
            if (this.seen.size > 300) this.seen.delete(this.seen.values().next().value as string);
          }
          void this.handleMessage(message, name).catch((err) =>
            log.warn(`whatsapp message failed: ${(err as Error).message}`),
          );
        }
      }
    }
    return { status: 200, body: "EVENT_RECEIVED", contentType: "text/plain" };
  }

  private async handleMessage(message: WhatsAppMessage, name: string | null): Promise<void> {
    if (!this.context) return;
    const files: InboundFile[] = [];
    const media = message.image ?? message.document ?? message.audio ?? message.voice ?? message.video ?? message.sticker;
    if (media?.id) {
      try {
        files.push(await this.download(media));
      } catch (err) {
        log.warn(`whatsapp media skipped: ${(err as Error).message}`);
      }
    }
    const text = (message.text?.body ?? media?.caption ?? "").trim();
    if (!text && !files.length) return;
    await this.context.onMessage({
      conversationId: message.from!,
      userId: message.from ?? null,
      userName: name,
      text,
      files,
      messageId: message.id,
    });
  }

  private async download(media: WhatsAppMedia): Promise<InboundFile> {
    const meta = await httpJson<{ url?: string; mime_type?: string; file_size?: number }>(
      `${apiBase()}/${this.version}/${media.id}`,
      { headers: { authorization: `Bearer ${this.accessToken}` } },
    );
    if (!meta.url) throw new Error("WhatsApp did not return a media URL");
    const downloaded = await downloadBytes(meta.url, { headers: { authorization: `Bearer ${this.accessToken}` } });
    return {
      name: safeName(media.filename ?? `whatsapp-${media.id}`),
      mime: meta.mime_type ?? downloaded.mime,
      data: downloaded.bytes,
    };
  }
}
