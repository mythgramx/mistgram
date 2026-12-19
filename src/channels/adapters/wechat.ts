import type {
  ChannelAdapterContext,
  InboundFile,
  OutboundMessage,
  WebhookAdapter,
  WebhookRequest,
  WebhookResult,
} from "../types.ts";
import { chunkText, httpJson, mimeFor, safeEqual, safeName, sha1Hex, xmlText } from "../util.ts";
import { createLogger } from "../../util/logger.ts";

const log = createLogger("channel-wechat");

function apiBase(): string {
  return (process.env.MISTGRAM_WECHAT_API ?? "https://api.weixin.qq.com").replace(/\/+$/, "");
}

interface WeChatTokenResponse {
  access_token?: string;
  expires_in?: number;
  errcode?: number;
  errmsg?: string;
}

interface WeChatSendResponse {
  errcode?: number;
  errmsg?: string;
}

/**
 * WeChat Official Account adapter.
 *
 * WeChat delivers messages as signed XML to a public URL. An agent run takes longer than the
 * 5-second passive reply window, so the webhook acknowledges immediately and the answer is pushed
 * with the customer service message API (verified service account required, 48-hour window).
 */
export class WeChatAdapter implements WebhookAdapter {
  private appId: string;
  private appSecret: string;
  private token: string;
  private context: ChannelAdapterContext | null = null;
  private accessToken: string | null = null;
  private expiresAt = 0;
  private seen = new Set<string>();

  constructor(config: Record<string, unknown>) {
    this.appId = String(config.appId ?? "").trim();
    this.appSecret = String(config.appSecret ?? "").trim();
    this.token = String(config.token ?? "").trim();
  }

  async start(context: ChannelAdapterContext): Promise<void> {
    this.context = context;
    context.setStatus("connecting", "Requesting an access token");
    const token = await this.ensureToken(true);
    context.setStatus("connected", token ? "Webhook ready" : "Connected");
  }

  async stop(): Promise<void> {
    this.context = null;
  }

  private async ensureToken(force = false): Promise<string> {
    if (!force && this.accessToken && Date.now() < this.expiresAt) return this.accessToken;
    const result = await httpJson<WeChatTokenResponse>(
      `${apiBase()}/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(this.appId)}&secret=${encodeURIComponent(this.appSecret)}`,
      {},
      20_000,
    );
    if (result.errcode || !result.access_token) {
      throw new Error(`WeChat rejected the credentials: ${result.errmsg ?? result.errcode ?? "unknown error"}`);
    }
    this.accessToken = result.access_token;
    this.expiresAt = Date.now() + Math.max(60, (result.expires_in ?? 7200) - 300) * 1000;
    return this.accessToken;
  }

  private signature(timestamp: string, nonce: string): string {
    return sha1Hex([this.token, timestamp, nonce].toSorted().join(""));
  }

  async handleWebhook(request: WebhookRequest): Promise<WebhookResult> {
    const signature = request.query.signature ?? "";
    const timestamp = request.query.timestamp ?? "";
    const nonce = request.query.nonce ?? "";
    if (!signature || !safeEqual(signature, this.signature(timestamp, nonce))) {
      return { status: 401, body: "Invalid signature", contentType: "text/plain" };
    }
    if (request.method === "GET") {
      return { status: 200, body: request.query.echostr ?? "", contentType: "text/plain" };
    }

    const xml = request.rawBody;
    const messageId = xmlText(xml, "MsgId");
    if (messageId && this.seen.has(messageId)) return { status: 200, body: "success", contentType: "text/plain" };
    if (messageId) {
      this.seen.add(messageId);
      if (this.seen.size > 300) this.seen.delete(this.seen.values().next().value as string);
    }
    void this.handleMessage(xml).catch((err) => log.warn(`wechat message failed: ${(err as Error).message}`));
    return { status: 200, body: "success", contentType: "text/plain" };
  }

  private async handleMessage(xml: string): Promise<void> {
    if (!this.context) return;
    const from = xmlText(xml, "FromUserName");
    if (!from) return;
    const type = (xmlText(xml, "MsgType") ?? "").toLowerCase();
    const files: InboundFile[] = [];
    let text = "";

    if (type === "text") {
      text = (xmlText(xml, "Content") ?? "").trim();
    } else {
      const mediaId = xmlText(xml, "MediaId");
      const fileName = xmlText(xml, "FileName");
      if (mediaId) {
        try {
          files.push(await this.download(mediaId, fileName ?? undefined));
        } catch (err) {
          log.warn(`wechat media skipped: ${(err as Error).message}`);
        }
      }
      const picUrl = xmlText(xml, "PicUrl");
      if (!files.length && picUrl) {
        try {
          const { downloadBytes } = await import("../util.ts");
          const downloaded = await downloadBytes(picUrl);
          files.push({ name: safeName(`wechat-${Date.now()}.jpg`), mime: downloaded.mime, data: downloaded.bytes });
        } catch (err) {
          log.warn(`wechat picture skipped: ${(err as Error).message}`);
        }
      }
      text = (xmlText(xml, "Recognition") ?? "").trim();
    }

    if (!text && !files.length) return;
    await this.context.onMessage({
      conversationId: from,
      userId: from,
      userName: null,
      text,
      files,
      messageId: messageIdFrom(xml),
    });
  }

  private async download(mediaId: string, fileName?: string): Promise<InboundFile> {
    const token = await this.ensureToken();
    const url = `${apiBase()}/cgi-bin/media/get?access_token=${encodeURIComponent(token)}&media_id=${encodeURIComponent(mediaId)}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`WeChat media download failed: HTTP ${response.status}`);
    const disposition = response.headers.get("content-disposition") ?? "";
    const headerName = /filename="?([^";]+)"?/i.exec(disposition)?.[1];
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 25 * 1024 * 1024) throw new Error("File is larger than 25 MB");
    const name = safeName(fileName ?? headerName ?? `wechat-${mediaId}`);
    return { name, mime: mimeFor(name), data: bytes };
  }

  async send(message: OutboundMessage): Promise<void> {
    for (const chunk of chunkText(message.text, 600)) {
      await this.sendJson({ touser: message.conversationId, msgtype: "text", text: { content: chunk } });
    }
    for (const file of message.files) {
      await this.sendFile(message.conversationId, file.path, file.name, file.mime);
    }
  }

  private async sendJson(payload: Record<string, unknown>): Promise<void> {
    const attempt = async (force = false) => {
      const token = await this.ensureToken(force);
      return httpJson<WeChatSendResponse>(
        `${apiBase()}/cgi-bin/message/custom/send?access_token=${encodeURIComponent(token)}`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) },
      );
    };
    let result = await attempt();
    if (result.errcode === 40001 || result.errcode === 42001) result = await attempt(true);
    if (result.errcode) throw new Error(`WeChat send failed: ${result.errmsg ?? result.errcode}`);
  }

  private async sendFile(to: string, path: string, name: string, mime: string): Promise<void> {
    const { readFile } = await import("node:fs/promises");
    const bytes = await readFile(path);
    const type = mime || mimeFor(path);
    // WeChat voice messages must be AMR or MP3; everything else (including generated WAV) is a file.
    const mediaType = type.startsWith("image/")
      ? "image"
      : /^audio\/(mpeg|mp3|amr)$/i.test(type)
        ? "voice"
        : "file";
    const token = await this.ensureToken();
    const form = new FormData();
    form.append("media", new Blob([bytes], { type }), safeName(name));
    const uploaded = await httpJson<{ media_id?: string; errcode?: number; errmsg?: string }>(
      `${apiBase()}/cgi-bin/media/upload?access_token=${encodeURIComponent(token)}&type=${mediaType}`,
      { method: "POST", body: form },
      120_000,
    );
    if (!uploaded.media_id) throw new Error(uploaded.errmsg ?? "WeChat media upload failed");
    const payload =
      mediaType === "image"
        ? { touser: to, msgtype: "image", image: { media_id: uploaded.media_id } }
        : mediaType === "voice"
          ? { touser: to, msgtype: "voice", voice: { media_id: uploaded.media_id } }
          : { touser: to, msgtype: "file", file: { media_id: uploaded.media_id } };
    await this.sendJson(payload);
  }
}

function messageIdFrom(xml: string): string | undefined {
  return xmlText(xml, "MsgId") ?? undefined;
}

