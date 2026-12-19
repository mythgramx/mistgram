import type { ChannelAdapter, ChannelAdapterContext, InboundFile, InboundMessage, OutboundMessage } from "../types.ts";
import { getChannelState, setChannelState } from "../store.ts";
import { chunkText, downloadBytes, httpJson, mimeFor, safeName, sleepAbortable } from "../util.ts";
import { createLogger } from "../../util/logger.ts";

const log = createLogger("channel-discord");

function apiBase(): string {
  return (process.env.MISTGRAM_DISCORD_API ?? "https://discord.com/api/v10").replace(/\/+$/, "");
}

interface DiscordAttachment {
  id: string;
  filename: string;
  content_type?: string | null;
  size?: number;
  url: string;
}

interface DiscordMessage {
  id: string;
  content: string;
  author: { id: string; username: string; global_name?: string | null; bot?: boolean };
  webhook_id?: string | null;
  attachments?: DiscordAttachment[];
}

interface DiscordUser {
  id: string;
  username: string;
}

/**
 * Discord adapter: bot token + REST polling.
 *
 * Polling avoids running a Gateway WebSocket while keeping the same result: new messages in one
 * channel become Mistgram runs, and answers are posted back as the bot.
 */
export class DiscordAdapter implements ChannelAdapter {
  private token: string;
  private channelId: string;
  private stopped = false;

  constructor(config: Record<string, unknown>) {
    this.token = String(config.botToken ?? "").trim();
    this.channelId = String(config.channelId ?? "").trim();
  }

  private async call<T>(path: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<T> {
    const result = await httpJson<T>(
      `${apiBase()}${path}`,
      {
        ...init,
        headers: {
          authorization: `Bot ${this.token}`,
          "content-type": "application/json",
          ...init.headers,
        },
      },
      timeoutMs,
    );
    return result;
  }

  async start(context: ChannelAdapterContext): Promise<void> {
    context.setStatus("connecting", "Validating bot token");
    const me = await this.call<DiscordUser>("/users/@me", {}, 15_000);
    context.setStatus("connected", `@${me.username}`);
    // Only messages sent after the channel connected are new work; history is not replayed.
    const cursor = await getChannelState(context.channel.id, "discord.cursor");
    if (!cursor) {
      const latest = await this.call<DiscordMessage[]>(`/channels/${this.channelId}/messages?limit=1`).catch(() => []);
      await setChannelState(context.channel.id, "discord.cursor", latest[0]?.id ?? "0");
    }
    void this.loop(context);
  }

  private async loop(context: ChannelAdapterContext): Promise<void> {
    while (!this.stopped && !context.signal.aborted) {
      try {
        const cursor = (await getChannelState(context.channel.id, "discord.cursor")) ?? "0";
        const messages = await this.call<DiscordMessage[]>(
          `/channels/${this.channelId}/messages?limit=50&after=${encodeURIComponent(cursor)}`,
        );
        messages.sort((a, b) => compareSnowflake(a.id, b.id));
        for (const message of messages) {
          await setChannelState(context.channel.id, "discord.cursor", message.id);
          await this.handleMessage(context, message);
        }
        context.setStatus("connected", "Listening");
      } catch (err) {
        if (this.stopped || context.signal.aborted) return;
        const message = (err as Error).message;
        log.warn(`discord poll failed: ${message}`);
        context.setStatus("error", message);
        if (/\b(401|403)\b/.test(message)) return;
        await sleepAbortable(5_000, context.signal);
      }
      await sleepAbortable(3_000, context.signal);
    }
  }

  private async handleMessage(context: ChannelAdapterContext, message: DiscordMessage): Promise<void> {
    if (message.author.bot || message.webhook_id) return;
    const files: InboundFile[] = [];
    for (const attachment of message.attachments ?? []) {
      if ((attachment.size ?? 0) > 25 * 1024 * 1024) continue;
      try {
        const downloaded = await downloadBytes(attachment.url);
        files.push({
          name: safeName(attachment.filename),
          mime: attachment.content_type ?? downloaded.mime,
          data: downloaded.bytes,
        });
      } catch (err) {
        log.warn(`discord attachment ${attachment.filename} skipped: ${(err as Error).message}`);
      }
    }
    const text = message.content.trim();
    if (!text && !files.length) return;
    await context.onMessage({
      conversationId: this.channelId,
      userId: message.author.id,
      userName: message.author.global_name || message.author.username,
      text,
      files,
      messageId: message.id,
    });
  }

  async send(message: OutboundMessage): Promise<void> {
    const chunks = chunkText(message.text, 1_900);
    for (const chunk of chunks) {
      await this.sendWithRetry({ content: chunk });
    }
    for (const file of message.files) {
      await this.sendWithRetry({}, file.path, file.name, file.mime);
    }
  }

  private async sendWithRetry(
    payload: Record<string, unknown>,
    path?: string,
    name?: string,
    mime?: string,
  ): Promise<void> {
    const attempt = async () => {
      const response = await fetch(`${apiBase()}/channels/${this.channelId}/messages`, {
        method: "POST",
        headers: { authorization: `Bot ${this.token}` },
        body: await this.body(payload, path, name, mime),
        signal: AbortSignal.timeout(60_000),
      });
      if (response.status === 429) {
        const data = (await response.json().catch(() => ({}))) as { retry_after?: number };
        throw Object.assign(new Error("Discord rate limited"), { retryAfter: data.retry_after ?? 1 });
      }
      if (!response.ok) {
        throw new Error(`Discord ${response.status}: ${(await response.text()).slice(0, 300)}`);
      }
    };
    try {
      await attempt();
    } catch (err) {
      const retryAfter = (err as Error & { retryAfter?: number }).retryAfter;
      if (!retryAfter) throw err;
      await new Promise((resolve) => setTimeout(resolve, Math.min(30, retryAfter) * 1000));
      await attempt();
    }
  }

  private async body(
    payload: Record<string, unknown>,
    path?: string,
    name?: string,
    mime?: string,
  ): Promise<RequestInit["body"]> {
    const base = { ...payload, allowed_mentions: { parse: [] as string[] } };
    if (!path) return JSON.stringify(base);
    const { readFile } = await import("node:fs/promises");
    const bytes = await readFile(path);
    const form = new FormData();
    form.append("payload_json", JSON.stringify(base));
    form.append("files[0]", new Blob([bytes], { type: mime ?? mimeFor(path) }), safeName(name ?? "file"));
    return form;
  }

  async stop(): Promise<void> {
    this.stopped = true;
  }
}

function compareSnowflake(a: string, b: string): number {
  try {
    const left = BigInt(a);
    const right = BigInt(b);
    return left < right ? -1 : left > right ? 1 : 0;
  } catch {
    return a.localeCompare(b);
  }
}
