import type { ChannelAdapter, ChannelAdapterContext, InboundFile, OutboundMessage } from "../types.ts";
import { getChannelState, setChannelState } from "../store.ts";
import { chunkText, downloadBytes, httpJson, mimeFor, safeName, sleepAbortable } from "../util.ts";
import { createLogger } from "../../util/logger.ts";

const log = createLogger("channel-slack");

function apiBase(): string {
  return (process.env.MISTGRAM_SLACK_API ?? "https://slack.com/api").replace(/\/+$/, "");
}

interface SlackFile {
  id: string;
  name?: string;
  mimetype?: string;
  size?: number;
  url_private_download?: string;
  url_private?: string;
}

interface SlackMessage {
  ts: string;
  text?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
  files?: SlackFile[];
}

interface SlackResponse<T> {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

/**
 * Slack adapter: bot token + Web API polling.
 *
 * Polling `conversations.history` avoids running a Socket Mode WebSocket and needs only the bot
 * scopes documented on the Channels page. Answers and generated files go back through
 * `chat.postMessage` and the files v2 upload API.
 */
export class SlackAdapter implements ChannelAdapter {
  private token: string;
  private channelId: string;
  private stopped = false;
  private selfId: string | null = null;

  constructor(config: Record<string, unknown>) {
    this.token = String(config.botToken ?? "").trim();
    this.channelId = String(config.channelId ?? "").trim();
  }

  private async call<T extends SlackResponse<unknown>>(method: string, payload: Record<string, unknown> = {}): Promise<T> {
    const result = await httpJson<T>(
      `${apiBase()}/${method}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.token}`,
          "content-type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(payload),
      },
      30_000,
    );
    if (!result.ok) throw new Error(`Slack ${method}: ${result.error ?? "request failed"}`);
    return result;
  }

  async start(context: ChannelAdapterContext): Promise<void> {
    context.setStatus("connecting", "Validating bot token");
    const auth = await this.call<SlackResponse<unknown> & { user_id?: string }>("auth.test");
    this.selfId = auth.user_id ?? null;
    context.setStatus("connected", this.selfId ? `Bot ${this.selfId}` : "Connected");
    const oldest = await getChannelState(context.channel.id, "slack.oldest");
    if (!oldest) {
      await setChannelState(context.channel.id, "slack.oldest", `${Math.floor(Date.now() / 1000)}.000000`);
    }
    void this.loop(context);
  }

  private async loop(context: ChannelAdapterContext): Promise<void> {
    while (!this.stopped && !context.signal.aborted) {
      try {
        const oldest = (await getChannelState(context.channel.id, "slack.oldest")) ?? "0";
        const result = await this.call<
          SlackResponse<unknown> & { messages?: SlackMessage[]; has_more?: boolean }
        >("conversations.history", { channel: this.channelId, limit: 50, oldest, inclusive: false });
        const messages = (result.messages ?? []).toSorted((a, b) => Number(a.ts) - Number(b.ts));
        for (const message of messages) {
          await setChannelState(context.channel.id, "slack.oldest", message.ts);
          await this.handleMessage(context, message);
        }
        context.setStatus("connected", "Listening");
      } catch (err) {
        if (this.stopped || context.signal.aborted) return;
        const message = (err as Error).message;
        log.warn(`slack poll failed: ${message}`);
        context.setStatus("error", message);
        if (/invalid_auth|not_authed|account_inactive|missing_scope|channel_not_found/i.test(message)) return;
        await sleepAbortable(5_000, context.signal);
      }
      await sleepAbortable(3_000, context.signal);
    }
  }

  private async handleMessage(context: ChannelAdapterContext, message: SlackMessage): Promise<void> {
    if (message.bot_id || message.subtype === "bot_message") return;
    if (this.selfId && message.user === this.selfId) return;
    const files: InboundFile[] = [];
    for (const file of message.files ?? []) {
      if ((file.size ?? 0) > 25 * 1024 * 1024) continue;
      const url = file.url_private_download ?? file.url_private;
      if (!url) continue;
      try {
        const downloaded = await downloadBytes(url, { headers: { authorization: `Bearer ${this.token}` } });
        files.push({
          name: safeName(file.name ?? "file"),
          mime: file.mimetype ?? downloaded.mime,
          data: downloaded.bytes,
        });
      } catch (err) {
        log.warn(`slack file ${file.name ?? file.id} skipped: ${(err as Error).message}`);
      }
    }
    const text = (message.text ?? "").trim();
    if (!text && !files.length) return;
    await context.onMessage({
      conversationId: this.channelId,
      userId: message.user ?? null,
      userName: message.user ?? null,
      text,
      files,
      messageId: message.ts,
    });
  }

  async send(message: OutboundMessage): Promise<void> {
    for (const chunk of chunkText(message.text, 3_500)) {
      await this.call("chat.postMessage", { channel: this.channelId, text: chunk, unfurl_links: false });
    }
    for (const file of message.files) {
      await this.upload(file.path, file.name, file.mime);
    }
  }

  private async upload(path: string, name: string, mime: string): Promise<void> {
    const { readFile } = await import("node:fs/promises");
    const bytes = await readFile(path);
    const start = await this.call<
      SlackResponse<unknown> & { upload_url?: string; file_id?: string }
    >("files.getUploadURLExternal", {
      filename: safeName(name),
      length: bytes.byteLength,
    });
    if (!start.upload_url || !start.file_id) throw new Error("Slack did not return an upload URL");
    const upload = await fetch(start.upload_url, {
      method: "POST",
      headers: { "content-type": mime || mimeFor(path) },
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(120_000),
    });
    if (!upload.ok) throw new Error(`Slack upload failed: HTTP ${upload.status}`);
    await this.call("files.completeUploadExternal", {
      files: [{ id: start.file_id, title: safeName(name) }],
      channel_id: this.channelId,
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
  }
}
