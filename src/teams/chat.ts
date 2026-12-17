import type { ChatMessage } from "../providers/types.ts";
import type {
  AgentEvent,
  Attachment,
  ContextLast,
  ContextState,
  MessageView,
  QueuedPrompt,
  SessionStatus,
  StoredEvent,
} from "../session/events.ts";
import { materialize } from "../session/events.ts";
import type { AttachedFileRecord } from "../attachments/index.ts";
import { newId } from "../util/ids.ts";
import { createLogger } from "../util/logger.ts";
import type { QueuedMessage } from "../session/session.ts";
import type { TeamAgentChatRecord, TeamChatAgentRole, TeamAgentStatus } from "./types.ts";

const log = createLogger("team-chat");
const COALESCE_MS = 16;
const DELTA_TYPES = new Set(["text_delta", "reasoning_delta", "tool_progress"]);

/** A message another agent of the same team sent while this agent was running. */
export interface TeamNotification {
  fromAgentId: string;
  fromName: string;
  text: string;
}

/**
 * One agent's conversation inside a multi-agent team chat. It implements the same surface
 * `Agent` needs (`AgentRunSession`), so the leader and every member run the exact ReAct loop,
 * tools and context management the main agent uses.
 *
 * Events live in RAM and are broadcast immediately; a 2 s flush writes them to SQLite and only
 * then clears the RAM tail, so a browser refresh never loses a run.
 */
export class TeamAgentChat {
  id: string;
  chatId: string;
  agentId: string;
  role: TeamChatAgentRole;
  title: string;
  workspace: string;
  status: SessionStatus;
  providerId: string | null;
  modelId: string | null;
  contextWindow: number | null;
  createdAt: number;
  updatedAt: number;
  seq = 0;
  persistedSeq = 0;
  pending: StoredEvent[] = [];
  conversation: ChatMessage[] = [];
  attachedFiles: AttachedFileRecord[] = [];
  usage = { prompt: 0, completion: 0, total: 0 };
  contextTokens = 0;
  contextBeforeTokens = 0;
  contextBusy = false;
  contextAction: "compaction" | "sliding" | null = null;
  contextLast: ContextLast | null = null;
  controller = new AbortController();
  running = false;
  error: string | null = null;
  pendingReportTo: string | null = null;
  pendingTask: string | null = null;
  /** True once this agent messaged the leader after the current delegation. */
  reportedSinceDelegate = false;
  notifications: TeamNotification[] = [];

  private subscribers = new Set<(ev: StoredEvent) => void>();
  private queue: QueuedMessage[] = [];
  private pendingText = new Map<string, string>();
  private pendingReasoning = new Map<string, string>();
  private pendingProgress = new Map<string, string>();
  private coalesceTimer: NodeJS.Timeout | null = null;
  private flushRequested: (() => void) | null = null;
  private statusHook: ((status: TeamAgentStatus) => void) | null = null;

  constructor(row: TeamAgentChatRecord, name: string) {
    this.id = row.id;
    this.chatId = row.chatId;
    this.agentId = row.agentId;
    this.role = row.role;
    this.title = name;
    this.workspace = row.workspace;
    this.status = row.status as SessionStatus;
    this.providerId = row.providerId;
    this.modelId = row.modelId;
    this.contextWindow = row.contextWindow;
    this.createdAt = row.createdAt;
    this.updatedAt = row.updatedAt;
    this.seq = row.lastSeq;
    this.persistedSeq = row.persistedSeq;
    this.usage = {
      prompt: row.promptTokens,
      completion: row.completionTokens,
      total: row.totalTokens,
    };
    this.contextTokens = row.contextTokens;
    this.error = row.error;
    this.pendingReportTo = row.pendingReportTo;
    this.pendingTask = row.pendingTask;
  }

  setFlushHook(fn: () => void) {
    this.flushRequested = fn;
  }

  setStatusHook(fn: (status: TeamAgentStatus) => void) {
    this.statusHook = fn;
  }

  applyContextState(state: ContextState) {
    if (state.tokens > 0) this.contextTokens = state.tokens;
    if (state.beforeTokens > 0) this.contextBeforeTokens = state.beforeTokens;
    this.contextBusy = state.busy && this.status === "running";
    this.contextAction = state.action;
    this.contextLast = state.last;
    if (state.contextWindow && state.contextWindow > 0) this.contextWindow = state.contextWindow;
  }

  private applyContextEvent(event: AgentEvent) {
    switch (event.type) {
      case "context":
        this.contextBeforeTokens = event.beforeTokens;
        this.contextTokens = event.beforeTokens;
        this.contextBusy = event.action !== "compacted";
        this.contextAction = event.method;
        break;
      case "context_compacted":
        if (event.contextWindow && event.contextWindow > 0) this.contextWindow = event.contextWindow;
        this.contextTokens = event.afterTokens;
        this.contextBeforeTokens = event.beforeTokens;
        this.contextBusy = false;
        this.contextAction = "compaction";
        this.contextLast = {
          action: "compaction",
          beforeTokens: event.beforeTokens,
          afterTokens: event.afterTokens,
          window: this.contextWindow ?? undefined,
          at: Date.now(),
          runId: event.runId,
        };
        break;
      case "context_sliding":
        if (event.contextWindow && event.contextWindow > 0) this.contextWindow = event.contextWindow;
        this.contextTokens = event.afterTokens;
        this.contextBeforeTokens = event.beforeTokens;
        this.contextBusy = false;
        this.contextAction = "sliding";
        this.contextLast = {
          action: "sliding",
          beforeTokens: event.beforeTokens,
          afterTokens: event.afterTokens,
          window: this.contextWindow ?? undefined,
          at: Date.now(),
        };
        break;
      case "context_usage":
        this.contextTokens = event.tokens;
        if (event.beforeTokens != null) this.contextBeforeTokens = event.beforeTokens;
        this.contextBusy = event.busy ?? false;
        if (event.action === "compaction" || event.action === "sliding") this.contextAction = event.action;
        if (event.last) this.contextLast = event.last;
        break;
      case "status":
        if (event.status !== "running") this.contextBusy = false;
        break;
      default:
        break;
    }
  }

  private emitRaw(event: AgentEvent) {
    const seq = ++this.seq;
    const row: StoredEvent = { seq, type: event.type, data: JSON.stringify(event), ts: Date.now() };
    this.pending.push(row);
    this.updatedAt = row.ts;
    for (const sub of this.subscribers) {
      try {
        sub(row);
      } catch (err) {
        log.warn(`subscriber failed: ${(err as Error).message}`);
      }
    }
    if (this.pending.length > 512) this.flushRequested?.();
  }

  emit(event: AgentEvent) {
    if (DELTA_TYPES.has(event.type)) throw new Error("use delta() for delta events");
    this.flushDeltas();
    this.applyContextEvent(event);
    this.emitRaw(event);
  }

  delta(kind: "text" | "reasoning", messageId: string, text: string) {
    if (!text) return;
    const map = kind === "text" ? this.pendingText : this.pendingReasoning;
    map.set(messageId, (map.get(messageId) ?? "") + text);
    this.scheduleCoalesce();
  }

  toolProgress(toolCallId: string, stream: "stdout" | "stderr", chunk: string) {
    if (!chunk) return;
    const key = `${toolCallId}\u0000${stream}`;
    this.pendingProgress.set(key, (this.pendingProgress.get(key) ?? "") + chunk);
    this.scheduleCoalesce();
  }

  private scheduleCoalesce() {
    if (this.coalesceTimer) return;
    this.coalesceTimer = setTimeout(() => {
      this.coalesceTimer = null;
      this.flushDeltas();
    }, COALESCE_MS);
    this.coalesceTimer.unref?.();
  }

  flushDeltas() {
    if (this.coalesceTimer) {
      clearTimeout(this.coalesceTimer);
      this.coalesceTimer = null;
    }
    if (this.pendingText.size) {
      const entries = [...this.pendingText];
      this.pendingText.clear();
      for (const [messageId, text] of entries) this.emitRaw({ type: "text_delta", messageId, text });
    }
    if (this.pendingReasoning.size) {
      const entries = [...this.pendingReasoning];
      this.pendingReasoning.clear();
      for (const [messageId, text] of entries) this.emitRaw({ type: "reasoning_delta", messageId, text });
    }
    if (this.pendingProgress.size) {
      const entries = [...this.pendingProgress];
      this.pendingProgress.clear();
      for (const [key, chunk] of entries) {
        const [toolCallId, stream] = key.split("\u0000");
        this.emitRaw({ type: "tool_progress", toolCallId, stream: stream as "stdout" | "stderr", chunk });
      }
    }
  }

  subscribe(fn: (ev: StoredEvent) => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  setStatus(status: SessionStatus) {
    if (this.status === status) return;
    this.status = status;
    this.emit({ type: "status", status });
    this.statusHook?.(status as TeamAgentStatus);
  }

  addUsage(usage: { promptTokens: number; completionTokens: number; totalTokens: number }) {
    this.usage = {
      prompt: usage.promptTokens > 0 ? usage.promptTokens : this.usage.prompt,
      completion: this.usage.completion + usage.completionTokens,
      total: this.usage.total + (usage.totalTokens || usage.promptTokens + usage.completionTokens),
    };
  }

  abort() {
    this.controller.abort();
    this.queue = [];
    this.flushDeltas();
  }

  resetAbortController() {
    this.controller = new AbortController();
  }

  queueMessage(
    text: string,
    attachments: Attachment[] = [],
    retry = false,
    notify = true,
    meta?: { fromAgentId: string; fromName: string },
  ): QueuedMessage {
    const item: QueuedMessage = {
      id: newId("q"),
      text,
      attachments,
      createdAt: Date.now(),
      retry,
      ...(meta ? { meta } : {}),
    };
    this.queue.push(item);
    void notify;
    return item;
  }

  takeQueued(): QueuedMessage | undefined {
    return this.queue.shift();
  }

  clearQueue() {
    this.queue = [];
  }

  queueSnapshot(): QueuedPrompt[] {
    return this.queue.map(({ id, text, attachments, createdAt }) => ({ id, text, attachments, createdAt }));
  }

  /** Incoming agent-to-agent message: delivered with the next tool results, never queued. */
  notify(notification: TeamNotification): void {
    this.notifications.push(notification);
  }

  takeNotifications(): TeamNotification[] {
    const out = this.notifications;
    this.notifications = [];
    return out;
  }

  pushUserMessage(
    text: string,
    attachments: Attachment[] = [],
    injectedContext = "",
    meta?: { fromAgentId: string; fromName: string },
  ): string {
    const messageId = newId("msg");
    const note = attachments.length
      ? `\n\n[Attached files for this request — read them with file_read before answering]\n${attachments
          .map((attachment) => `- ${attachment.path}${attachment.isDirectory ? "/ (directory)" : ""} (${attachment.name})`)
          .join("\n")}`
      : "";
    const injected = injectedContext.trim() ? `\n\n${injectedContext}` : "";
    if (meta) {
      this.emit({
        type: "team_message",
        messageId,
        fromAgentId: meta.fromAgentId,
        fromName: meta.fromName,
        text,
      });
      this.conversation.push({ role: "user", content: `[Message from ${meta.fromName}]\n${text}${note}${injected}` });
      return messageId;
    }
    this.emit({ type: "user_message", messageId, text, attachments });
    this.conversation.push({ role: "user", content: `${text}${note}${injected}` });
    return messageId;
  }

  /** The chat name comes from the session row, not from an individual agent. */
  setTitle(): void {
    // no-op
  }

  messages(): MessageView[] {
    return materialize(this.pending);
  }

  snapshot() {
    return {
      id: this.id,
      title: this.title,
      workspace: this.workspace,
      status: this.status,
      providerId: this.providerId,
      modelId: this.modelId,
      customAgent: null,
      contextWindow: this.contextWindow,
      archived: false,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      lastSeq: this.seq,
      persistedSeq: this.persistedSeq,
      usage: this.usage,
      contextTokens: this.contextTokens,
      contextBeforeTokens: this.contextBeforeTokens,
      contextBusy: this.contextBusy,
      contextAction: this.contextAction,
      contextLast: this.contextLast,
      running: this.running,
      queued: 0,
      queuedMessages: [],
      attachedFiles: this.attachedFiles,
      teamChat: true,
      teamId: this.chatId,
      agentId: this.agentId,
      agentName: this.title,
      agentRole: this.role,
      error: this.error,
    };
  }
}
