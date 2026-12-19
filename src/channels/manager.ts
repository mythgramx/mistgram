import { mkdir, stat, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { globalBus, publish, type GlobalEvent } from "../session/bus.ts";
import { manager } from "../session/manager.ts";
import { listAttachedFiles } from "../attachments/index.ts";
import { datadir } from "../datadir/index.ts";
import { newId } from "../util/ids.ts";
import { createLogger } from "../util/logger.ts";
import { db } from "../db/index.ts";
import { repo } from "../db/repo.ts";
import { TelegramAdapter } from "./adapters/telegram.ts";
import { DiscordAdapter } from "./adapters/discord.ts";
import { SlackAdapter } from "./adapters/slack.ts";
import { WhatsAppAdapter } from "./adapters/whatsapp.ts";
import { WeChatAdapter } from "./adapters/wechat.ts";
import { WebchatAdapter } from "./adapters/webchat.ts";
import {
  getChannel,
  getConversation,
  linkConversation,
  listChannels,
  markDelivered,
  setChannelStatus,
  setConversationWorkspace,
  unlinkConversation,
  updateChannel,
} from "./store.ts";
import { missingChannelFields } from "./catalog.ts";
import type {
  ChannelAdapter,
  ChannelAdapterContext,
  ChannelRecord,
  ChannelStatus,
  InboundFile,
  InboundMessage,
  OutboundFile,
  WebhookRequest,
  WebhookResult,
  ChannelConversation,
} from "./types.ts";
import { isWebhookAdapter } from "./types.ts";
import { mimeFor, safeName } from "./util.ts";
import { type MessageView } from "../session/events.ts";

const log = createLogger("channels");

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 10;

interface PendingDelivery {
  channelId: string;
  conversationId: string;
  baseline: number;
  createdAt: number;
}

export interface ChannelDelivery {
  text: string;
  files: OutboundFile[];
}

export function createAdapter(channel: ChannelRecord): ChannelAdapter {
  switch (channel.kind) {
    case "telegram":
      return new TelegramAdapter(channel.config);
    case "discord":
      return new DiscordAdapter(channel.config);
    case "slack":
      return new SlackAdapter(channel.config);
    case "whatsapp":
      return new WhatsAppAdapter(channel.config);
    case "wechat":
      return new WeChatAdapter(channel.config);
    case "webchat":
      return new WebchatAdapter(channel.id, channel.config);
    default:
      throw new Error(`Unsupported channel kind: ${channel.kind}`);
  }
}

/**
 * Build the one message a channel receives for a run.
 *
 * Channels get the final assistant text only — never reasoning, tool rows or intermediate turns —
 * plus every file the agent attached and every voice clip it produced during the run.
 */
export function buildChannelDelivery(messages: MessageView[], baseline: number): ChannelDelivery {
  const start = Math.max(0, Math.min(baseline, messages.length));
  const turn = messages.slice(start).filter((message) => !message.superseded);
  const assistants = turn.filter((message) => message.role === "assistant");
  const finalText = assistants.toReversed().find((message) => message.text.trim())?.text.trim() ?? "";
  const errors = assistants.map((message) => message.error?.trim()).filter((value): value is string => Boolean(value));

  const files: OutboundFile[] = [];
  const seen = new Set<string>();
  const add = (path: string | null | undefined, name: string, mime: string) => {
    if (!path || seen.has(path)) return;
    seen.add(path);
    files.push({ path, name, mime: mime || mimeFor(path) });
  };
  for (const message of assistants) {
    for (const clip of message.speech ?? []) {
      if (clip.path) add(clip.path, basename(clip.path), mimeFor(clip.path));
    }
  }
  for (const message of turn) {
    for (const call of message.toolCalls ?? []) {
      for (const file of call.attachedFiles ?? []) add(file.path, file.name, file.mime);
    }
  }

  const last = assistants.toReversed().find((message) => message.text.trim());
  const stopped = Boolean(last?.aborted);
  const text = stopped
    ? finalText
      ? `Stopped early. Partial answer:\n\n${finalText}`
      : "Stopped early."
    : finalText ||
      (errors.length
        ? `The task failed:\n${errors.join("\n")}`
        : files.length
          ? "Here is the file."
          : "(The task finished without a text answer.)");
  return { text, files };
}

export const CHANNEL_HELP = [
  "Mistgram channel commands:",
  "/new — start a fresh chat (new session)",
  "/stop — stop the current task",
  "/status — show the session, model, workspace and queue",
  "/files — list the files the agent attached in this chat",
  "/rename <title> — rename this chat",
  "/workspace <absolute path> — start a new chat in another folder",
  "/archive — archive this chat and start fresh on the next message",
  "/help — show this list",
  "",
  "Send any other text to run a task. Attach files with the channel's attachment button; they are saved to the session and read by the agent. Only the final answer, generated voice and attached files are sent back.",
].join("\n");

class ChannelManager {
  private adapters = new Map<string, ChannelAdapter>();
  private controllers = new Map<string, AbortController>();
  private pending = new Map<string, PendingDelivery>();
  private started = false;
  private listener: ((event: GlobalEvent) => void) | null = null;

  async init(): Promise<void> {
    if (!this.listener) {
      this.listener = (event) => {
        if (event.type === "session_status" && event.sessionId && event.status !== "running") {
          void this.onSessionFinished(event.sessionId).catch((err) =>
            log.warn(`channel delivery failed: ${(err as Error).message}`),
          );
        }
      };
      globalBus.on("event", this.listener);
    }
    this.started = true;
    const channels = await listChannels();
    for (const channel of channels) {
      if (!channel.enabled) continue;
      void this.connect(channel.id).catch((err) =>
        log.warn(`channel ${channel.kind}/${channel.name} did not start: ${(err as Error).message}`),
      );
    }
    log.info(`channels ready (${channels.filter((channel) => channel.enabled).length} enabled)`);
  }

  async shutdown(): Promise<void> {
    this.started = false;
    if (this.listener) {
      globalBus.off("event", this.listener);
      this.listener = null;
    }
    for (const id of this.adapters.keys()) await this.disconnect(id).catch(() => {});
    this.pending.clear();
  }

  async connect(id: string): Promise<ChannelRecord> {
    const channel = await getChannel(id);
    if (!channel) throw new Error("Channel not found.");
    if (!channel.enabled) throw new Error("This channel is disabled.");
    const missing = missingChannelFields(channel.kind, channel.config);
    if (missing.length) throw new Error(`Missing required fields: ${missing.join(", ")}`);

    await this.disconnect(id, false);
    const adapter = createAdapter(channel);
    const controller = new AbortController();
    this.adapters.set(id, adapter);
    this.controllers.set(id, controller);
    const lastStatus: { value: { status: ChannelStatus; message?: string | null } | null } = { value: null };
    const context: ChannelAdapterContext = {
      channel,
      signal: controller.signal,
      onMessage: (message) => this.handleInbound(channel.id, message),
      setStatus: (status, message) => {
        lastStatus.value = { status, message };
        void this.applyStatus(channel.id, status, message);
      },
    };
    try {
      await adapter.start(context);
      // Make the status visible to the API response that follows connect/create.
      if (lastStatus.value) await this.applyStatus(channel.id, lastStatus.value.status, lastStatus.value.message);
    } catch (err) {
      this.adapters.delete(id);
      this.controllers.delete(id);
      await this.applyStatus(id, "error", (err as Error).message);
      throw err;
    }
    return (await getChannel(id))!;
  }

  async disconnect(id: string, persist = true): Promise<void> {
    const controller = this.controllers.get(id);
    controller?.abort();
    this.controllers.delete(id);
    const adapter = this.adapters.get(id);
    this.adapters.delete(id);
    if (adapter) await adapter.stop().catch(() => {});
    if (persist) await this.applyStatus(id, "disconnected", null);
  }

  async restart(id: string): Promise<ChannelRecord> {
    const channel = await getChannel(id);
    if (!channel) throw new Error("Channel not found.");
    if (!channel.enabled) {
      await this.disconnect(id, true);
      return channel;
    }
    return this.connect(id);
  }

  async test(id: string): Promise<void> {
    const adapter = this.adapters.get(id);
    const channel = await getChannel(id);
    if (!adapter || !channel) throw new Error("Connect the channel first.");
    const conversation = await db.all<{ conversation_id: string }>(
      "SELECT conversation_id FROM channel_conversations WHERE channel_id = ? LIMIT 1",
      [id],
    );
    const target = conversation[0]?.conversation_id;
    if (!target) {
      throw new Error("Send one message from the channel first, so Mistgram knows where to reply.");
    }
    await adapter.send({
      conversationId: target,
      text: "Mistgram is connected. Send a task here and the answer will arrive when it finishes.",
      files: [],
    });
  }

  private async applyStatus(id: string, status: ChannelStatus, message?: string | null): Promise<void> {
    await setChannelStatus(id, status, message ?? null).catch(() => {});
    publish({ type: "channel", id });
  }

  // ---- inbound ---------------------------------------------------------

  async handleInbound(channelId: string, message: InboundMessage): Promise<void> {
    const channel = await getChannel(channelId);
    if (!channel || !channel.enabled) return;
    const adapter = this.adapters.get(channelId);
    if (!adapter) return;

    const text = message.text.trim();
    if (text.startsWith("/")) {
      const handled = await this.command(channel, adapter, message, text);
      if (handled) return;
    }

    const existing = await getConversation(channelId, message.conversationId);
    if (!existing && channel.kind !== "webchat") {
      // The webchat widget renders the welcome itself, so sending it here would duplicate it.
      const welcome = String(channel.config.welcome ?? "").trim();
      if (welcome) await this.safeSend(adapter, message.conversationId, welcome);
    }

    const conversation = await this.resolveConversation(channel, message);
    const session = await manager.getOrLoad(conversation.sessionId);
    if (!session) {
      await this.safeSend(adapter, message.conversationId, "This chat could not be loaded. Send /new to start a new one.");
      return;
    }

    let attachments;
    try {
      attachments = await this.saveFiles(conversation.sessionId, message.files);
    } catch (err) {
      await this.safeSend(adapter, message.conversationId, `Could not save the attached file: ${(err as Error).message}`);
      return;
    }

    const snapshot = await manager.snapshot(conversation.sessionId);
    if (!this.pending.has(conversation.sessionId)) {
      this.pending.set(conversation.sessionId, {
        channelId,
        conversationId: message.conversationId,
        baseline: snapshot?.messages.length ?? 0,
        createdAt: Date.now(),
      });
    }

    try {
      const result = await manager.start(conversation.sessionId, text || "(file)", attachments);
      if (result.queued) {
        const count = result.queue?.length ?? 1;
        await this.safeSend(
          adapter,
          message.conversationId,
          `A task is running right now. Your message is queued (${count} pending) and will run next. Send /stop to interrupt the current task.`,
        );
      }
    } catch (err) {
      // manager.start emits an `error` event and an `error` status before rethrowing, so the
      // delivery watcher already has the message to send. Sending here too would duplicate it.
      log.warn(`channel run did not start: ${(err as Error).message}`);
    }
  }

  private async resolveConversation(channel: ChannelRecord, message: InboundMessage): Promise<ChannelConversation> {
    const existing = await getConversation(channel.id, message.conversationId);
    if (existing) {
      const session = await manager.getOrLoad(existing.sessionId);
      if (session && !session.archived) return existing;
    }
    const workspace =
      existing?.workspace ??
      channel.workspace ??
      (await repo.getSetting("default_workspace")) ??
      datadir.defaultWorkspace;
    return this.createConversationSession(channel, message, workspace);
  }

  private async createConversationSession(
    channel: ChannelRecord,
    message: InboundMessage,
    workspace: string,
  ): Promise<ChannelConversation> {
    const session = await manager.create({
      workspace,
      providerId: channel.providerId,
      modelId: channel.modelId,
      customAgent: channel.agent,
      title: titleFrom(message.text),
      channelId: channel.id,
    });
    await linkConversation({
      channelId: channel.id,
      conversationId: message.conversationId,
      sessionId: session.id,
      workspace,
    });
    log.info(`channel ${channel.kind}/${channel.name} started session ${session.id}`);
    return (await getConversation(channel.id, message.conversationId))!;
  }

  private async saveFiles(sessionId: string, files: InboundFile[]) {
    if (!files.length) return [];
    const directory = join(datadir.uploads, safeName(sessionId, "session"));
    await mkdir(directory, { recursive: true });
    const attachments: { id: string; name: string; path: string; size: number; mime: string }[] = [];
    for (const file of files.slice(0, MAX_FILES)) {
      if (file.data.byteLength > MAX_FILE_BYTES) continue;
      const id = newId("up");
      const name = safeName(file.name || "file");
      const target = join(directory, `${id}-${name}`);
      await writeFile(target, file.data);
      attachments.push({ id, name, path: target, size: file.data.byteLength, mime: file.mime || mimeFor(name) });
      await repo.exec(
        "INSERT OR REPLACE INTO uploads(id, session_id, path, name, size, mime, created_at) VALUES (?,?,?,?,?,?,?)",
        [id, sessionId, target, name, file.data.byteLength, file.mime ?? null, Date.now()],
      );
    }
    return attachments;
  }

  // ---- commands --------------------------------------------------------

  private async command(
    channel: ChannelRecord,
    adapter: ChannelAdapter,
    message: InboundMessage,
    text: string,
  ): Promise<boolean> {
    const [raw, ...rest] = text.split(/\s+/);
    const command = raw.toLowerCase().replace(/@.*$/, "");
    const argument = rest.join(" ").trim();
    const existing = await getConversation(channel.id, message.conversationId);

    switch (command) {
      case "/start":
      case "/help": {
        if (command === "/start" && !existing) await this.resolveConversation(channel, message);
        await this.safeSend(adapter, message.conversationId, CHANNEL_HELP);
        return true;
      }
      case "/new": {
        await unlinkConversation(channel.id, message.conversationId);
        const workspace = existing?.workspace ?? channel.workspace ?? (await repo.getSetting("default_workspace")) ?? datadir.defaultWorkspace;
        await this.createConversationSession(channel, message, workspace);
        await this.safeSend(adapter, message.conversationId, "New chat started. Send a task when you are ready.");
        return true;
      }
      case "/stop":
      case "/abort": {
        if (!existing) {
          await this.safeSend(adapter, message.conversationId, "There is no active chat. Send a task to start one.");
          return true;
        }
        const stopped = await manager.abort(existing.sessionId);
        await this.safeSend(adapter, message.conversationId, stopped ? "Stopped the current task." : "Nothing was running.");
        return true;
      }
      case "/status": {
        if (!existing) {
          await this.safeSend(adapter, message.conversationId, "No chat yet. Send a task or /new to start one.");
          return true;
        }
        const snapshot = await manager.snapshot(existing.sessionId);
        if (!snapshot) {
          await this.safeSend(adapter, message.conversationId, "This chat no longer exists. Send /new to start a new one.");
          return true;
        }
        const session = snapshot.session;
        const lines = [
          `Status: ${session.status}${session.queued ? ` · ${session.queued} queued` : ""}`,
          `Session: ${session.id}`,
          `Model: ${session.providerId ?? "default"} / ${session.modelId ?? "default"}`,
          `Workspace: ${session.workspace}`,
          `Title: ${session.title}`,
        ];
        await this.safeSend(adapter, message.conversationId, lines.join("\n"));
        return true;
      }
      case "/files": {
        if (!existing) {
          await this.safeSend(adapter, message.conversationId, "No files yet. Send a task first.");
          return true;
        }
        const files = await listAttachedFiles(existing.sessionId);
        if (!files.length) {
          await this.safeSend(adapter, message.conversationId, "The agent has not attached any files in this chat.");
          return true;
        }
        await this.safeSend(
          adapter,
          message.conversationId,
          ["Files attached by the agent:", ...files.map((file) => `- ${file.name} (${Math.round(file.size / 1024)} KB)`), "", "Send /status for the session details."].join("\n"),
        );
        return true;
      }
      case "/rename": {
        if (!existing) return false;
        if (!argument) {
          await this.safeSend(adapter, message.conversationId, "Usage: /rename <new title>");
          return true;
        }
        await manager.update(existing.sessionId, { title: argument.slice(0, 120) });
        await this.safeSend(adapter, message.conversationId, `Renamed to “${argument.slice(0, 120)}”.`);
        return true;
      }
      case "/workspace": {
        if (!argument || !isAbsolute(argument)) {
          await this.safeSend(adapter, message.conversationId, "Usage: /workspace /absolute/path — a new chat is started in that folder.");
          return true;
        }
        const info = await stat(argument).catch(() => null);
        if (!info?.isDirectory()) {
          await this.safeSend(adapter, message.conversationId, `Not a directory: ${argument}`);
          return true;
        }
        await unlinkConversation(channel.id, message.conversationId);
        await this.createConversationSession(channel, message, argument);
        await setConversationWorkspace(channel.id, message.conversationId, argument);
        await this.safeSend(adapter, message.conversationId, `New chat started in ${argument}.`);
        return true;
      }
      case "/archive": {
        if (!existing) return false;
        await manager.setArchived(existing.sessionId, true);
        await unlinkConversation(channel.id, message.conversationId);
        await this.safeSend(adapter, message.conversationId, "Chat archived. The next message starts a new one.");
        return true;
      }
      default:
        return false;
    }
  }

  // ---- outbound --------------------------------------------------------

  private async onSessionFinished(sessionId: string): Promise<void> {
    const pending = this.pending.get(sessionId);
    if (!pending) return;
    this.pending.delete(sessionId);
    await this.deliver(sessionId, pending);
  }

  private async deliver(sessionId: string, pending: PendingDelivery): Promise<void> {
    const channel = await getChannel(pending.channelId);
    const adapter = this.adapters.get(pending.channelId);
    if (!channel || !channel.enabled || !adapter) return;
    const snapshot = await manager.snapshot(sessionId);
    if (!snapshot) return;
    const conversation = await getConversation(pending.channelId, pending.conversationId);
    if (conversation && snapshot.lastSeq <= conversation.lastDeliveredSeq) return;

    const delivery = buildChannelDelivery(snapshot.messages, pending.baseline);
    const files = delivery.files.filter((file) => file.path && isAbsolute(file.path));
    await adapter.send({ conversationId: pending.conversationId, text: delivery.text, files });
    await markDelivered(pending.channelId, pending.conversationId, snapshot.lastSeq);
  }

  private async safeSend(adapter: ChannelAdapter, conversationId: string, text: string): Promise<void> {
    try {
      await adapter.send({ conversationId, text, files: [] });
    } catch (err) {
      log.warn(`channel send failed: ${(err as Error).message}`);
    }
  }

  // ---- webhooks --------------------------------------------------------

  async handleWebhook(kind: string, id: string, request: WebhookRequest): Promise<WebhookResult> {
    const channel = await getChannel(id);
    if (!channel || channel.kind !== kind || !channel.enabled) {
      return { status: 404, body: "Channel not found", contentType: "text/plain" };
    }
    let adapter = this.adapters.get(id);
    if (!adapter) {
      try {
        await this.connect(id);
      } catch (err) {
        return { status: 502, body: (err as Error).message, contentType: "text/plain" };
      }
      adapter = this.adapters.get(id);
    }
    if (!adapter || !isWebhookAdapter(adapter)) {
      return { status: 404, body: "Not a webhook channel", contentType: "text/plain" };
    }
    return adapter.handleWebhook(request);
  }

  isConnected(id: string): boolean {
    return this.adapters.has(id);
  }

  /** Update the stored config and reconnect when needed (routes use this). */
  async reconfigure(id: string, patch: Parameters<typeof updateChannel>[1]): Promise<ChannelRecord | null> {
    const channel = await updateChannel(id, patch);
    if (!channel) return null;
    if (channel.enabled) await this.connect(id).catch(() => {});
    else await this.disconnect(id, true);
    return channel;
  }

  get isStarted(): boolean {
    return this.started;
  }
}

function titleFrom(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || clean.startsWith("/")) return "Channel chat";
  return clean.slice(0, 70);
}

export const channelManager = new ChannelManager();
