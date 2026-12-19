import type { ChannelAdapter, ChannelAdapterContext, InboundFile, InboundMessage, OutboundMessage } from "../types.ts";
import { getChannelState, setChannelState } from "../store.ts";
import {
  chunkText,
  downloadBytes,
  httpJson,
  mimeFor,
  safeName,
  sleepAbortable,
} from "../util.ts";
import { createLogger } from "../../util/logger.ts";

const log = createLogger("channel-telegram");

function apiBase(): string {
  return (process.env.MISTGRAM_TELEGRAM_API ?? "https://api.telegram.org").replace(/\/+$/, "");
}

interface TelegramUser {
  id: number;
  is_bot?: boolean;
  username?: string;
  first_name?: string;
}

interface TelegramFileRef {
  file_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: { id: number; type: string; title?: string; username?: string; first_name?: string };
  text?: string;
  caption?: string;
  photo?: { file_id: string; file_size?: number }[];
  document?: TelegramFileRef;
  audio?: TelegramFileRef;
  voice?: TelegramFileRef;
  video?: TelegramFileRef;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

interface TelegramResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  parameters?: { retry_after?: number };
}

/**
 * Telegram Bot API adapter.
 *
 * Inbound uses long polling, so Mistgram works from a laptop without a public URL. Each Telegram
 * chat maps to one Mistgram session; files are downloaded with getFile and attached to the run.
 */
export class TelegramAdapter implements ChannelAdapter {
  private token: string;
  private allowed: Set<string>;
  private stopped = false;
  private context: ChannelAdapterContext | null = null;

  constructor(config: Record<string, unknown>) {
    this.token = String(config.botToken ?? "").trim();
    this.allowed = new Set(
      String(config.allowedChats ?? "")
        .split(/[\s,]+/)
        .map((value) => value.trim())
        .filter(Boolean),
    );
  }

  private url(method: string): string {
    return `${apiBase()}/bot${this.token}/${method}`;
  }

  private async call<T>(method: string, payload: Record<string, unknown> = {}, signal?: AbortSignal, timeoutMs = 30_000): Promise<T> {
    const result = await httpJson<TelegramResponse<T>>(
      this.url(method),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal,
      },
      timeoutMs,
    );
    if (!result.ok) {
      const retry = result.parameters?.retry_after;
      const error = new Error(result.description ?? `Telegram ${method} failed`);
      (error as Error & { retryAfter?: number }).retryAfter = retry;
      throw error;
    }
    return result.result as T;
  }

  async start(context: ChannelAdapterContext): Promise<void> {
    this.context = context;
    context.setStatus("connecting", "Validating bot token");
    const me = await this.call<TelegramUser>("getMe", {}, context.signal, 15_000);
    context.setStatus("connected", me.username ? `@${me.username}` : "Connected");
    void this.loop(context);
  }

  private async loop(context: ChannelAdapterContext): Promise<void> {
    let offset = Number(await getChannelState(context.channel.id, "telegram.offset")) || 0;
    while (!this.stopped && !context.signal.aborted) {
      try {
        const updates = await this.call<TelegramUpdate[]>(
          "getUpdates",
          { offset, timeout: 25, allowed_updates: ["message"] },
          context.signal,
          40_000,
        );
        for (const update of updates) {
          offset = update.update_id + 1;
          await setChannelState(context.channel.id, "telegram.offset", String(offset));
          if (update.message) await this.handleMessage(context, update.message);
        }
      } catch (err) {
        if (this.stopped || context.signal.aborted) return;
        const message = (err as Error).message;
        const retryAfter = (err as Error & { retryAfter?: number }).retryAfter;
        if (/\b(401|404)\b/.test(message)) {
          context.setStatus("error", `Telegram rejected the bot token: ${message}`);
          return;
        }
        log.warn(`telegram poll failed: ${message}`);
        context.setStatus("error", message);
        await sleepAbortable(retryAfter ? Math.min(60, retryAfter) * 1000 : 5_000, context.signal);
        if (!this.stopped && !context.signal.aborted) context.setStatus("connected", "Reconnected");
      }
    }
  }

  private async handleMessage(context: ChannelAdapterContext, message: TelegramMessage): Promise<void> {
    if (message.from?.is_bot) return;
    const chatId = String(message.chat.id);
    if (this.allowed.size && !this.allowed.has(chatId) && !this.allowed.has(message.from ? String(message.from.id) : "")) {
      log.info(`telegram ignored chat ${chatId} (not in allowedChats)`);
      return;
    }
    log.info(`telegram chat ${chatId} from ${message.from?.username ?? message.from?.first_name ?? "unknown"}`);

    const files: InboundFile[] = [];
    for (const ref of this.fileRefs(message)) {
      try {
        files.push(await this.download(ref, context.signal));
      } catch (err) {
        log.warn(`telegram file ${ref.file_id} skipped: ${(err as Error).message}`);
      }
    }

    const text = (message.text ?? message.caption ?? "").trim();
    if (!text && !files.length) return;
    const inbound: InboundMessage = {
      conversationId: chatId,
      userId: message.from ? String(message.from.id) : null,
      userName: message.from?.username ?? message.from?.first_name ?? null,
      text,
      files,
      messageId: String(message.message_id),
    };
    await context.onMessage(inbound);
  }

  private fileRefs(message: TelegramMessage): TelegramFileRef[] {
    const refs: TelegramFileRef[] = [];
    if (message.photo?.length) {
      const largest = message.photo[message.photo.length - 1];
      refs.push({ file_id: largest.file_id, mime_type: "image/jpeg" });
    }
    for (const ref of [message.document, message.audio, message.voice, message.video]) {
      if (ref?.file_id) refs.push(ref);
    }
    return refs;
  }

  private async download(ref: TelegramFileRef, signal: AbortSignal): Promise<InboundFile> {
    const file = await this.call<{ file_path?: string; file_size?: number }>("getFile", { file_id: ref.file_id }, signal);
    if (!file.file_path) throw new Error("Telegram did not return a file path");
    if (file.file_size && file.file_size > 20 * 1024 * 1024) throw new Error("File is larger than Telegram's 20 MB bot limit");
    const url = `${apiBase()}/file/bot${this.token}/${file.file_path}`;
    const downloaded = await downloadBytes(url, { signal });
    return {
      name: safeName(ref.file_name ?? file.file_path.split("/").pop() ?? "file"),
      mime: ref.mime_type ?? downloaded.mime,
      data: downloaded.bytes,
    };
  }

  async send(message: OutboundMessage): Promise<void> {
    if (!this.token) return;
    const chunks = chunkText(message.text, 4_000);
    for (const chunk of chunks) {
      await this.sendWithRetry("sendMessage", {
        chat_id: message.conversationId,
        text: chunk,
        disable_web_page_preview: true,
      });
    }
    for (const file of message.files) {
      await this.sendFile(message.conversationId, file.path, file.name, file.mime);
    }
  }

  private async sendWithRetry(method: string, payload: Record<string, unknown>): Promise<void> {
    try {
      await this.call(method, payload);
    } catch (err) {
      const retryAfter = (err as Error & { retryAfter?: number }).retryAfter;
      if (!retryAfter) throw err;
      await new Promise((resolve) => setTimeout(resolve, Math.min(30, retryAfter) * 1000));
      await this.call(method, payload);
    }
  }

  private async sendFile(chatId: string, path: string, name: string, mime: string): Promise<void> {
    const { readFile } = await import("node:fs/promises");
    const bytes = await readFile(path);
    const field = mime.startsWith("image/")
      ? "photo"
      : /^audio\/(ogg|opus)$/i.test(mime)
        ? "voice"
        : /^audio\//i.test(mime)
          ? "audio"
          : "document";
    const form = new FormData();
    form.append("chat_id", chatId);
    form.append(field, new Blob([bytes], { type: mime || mimeFor(path) }), safeName(name));
    const response = await fetch(this.url(field === "photo" ? "sendPhoto" : field === "voice" ? "sendVoice" : field === "audio" ? "sendAudio" : "sendDocument"), {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    const result = (await response.json()) as TelegramResponse<unknown>;
    if (!result.ok) throw new Error(result.description ?? `Telegram ${field} upload failed`);
  }

  async stop(): Promise<void> {
    this.stopped = true;
  }
}
