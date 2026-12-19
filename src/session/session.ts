import { newId } from "../util/ids.ts";
import type { ChatMessage } from "../providers/types.ts";
import type { AttachedFileRecord } from "../attachments/index.ts";
import type {
  Attachment,
  AgentEvent,
  ContextLast,
  ContextState,
  MessageView,
  QueuedPrompt,
  SessionStatus,
  StoredEvent,
} from "./events.ts";
import { materialize } from "./events.ts";
import { publish } from "./bus.ts";
import type { SessionRow } from "../db/repo.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("session");

export interface QueuedMessage extends QueuedPrompt {
  retry?: boolean;
  /** Set when another agent of the same team sent this message. */
  meta?: { fromAgentId: string; fromName: string };
}

const COALESCE_MS = 16;

/** Delta kinds are coalesced per stream so the DB stores chunks, not tokens. */
const DELTA_TYPES = new Set(["text_delta", "reasoning_delta", "tool_progress"]);

export class AgentSession {
  id: string;
  title: string;
  workspace: string;
  status: SessionStatus;
  providerId: string | null;
  modelId: string | null;
  customAgent: string | null;
  /** Set when this chat belongs to a multi-agent team. */
  teamId: string | null;
  /** Set when an automation started this chat. */
  scheduleId: string | null;
  /** Set when a channel conversation owns this chat. */
  channelId: string | null;
  contextWindow: number | null;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  seq = 0;
  persistedSeq = 0;
  pending: StoredEvent[] = [];
  conversation: ChatMessage[] = [];
  attachedFiles: AttachedFileRecord[] = [];
  usage = { prompt: 0, completion: 0, total: 0 };
  /** Estimated tokens in the most recent model request (system + tools + conversation). */
  contextTokens = 0;
  /** Request size that triggered the last context-management pass. */
  contextBeforeTokens = 0;
  contextBusy = false;
  contextAction: "compaction" | "sliding" | null = null;
  contextLast: ContextLast | null = null;
  controller = new AbortController();
  running = false;
  private subscribers = new Set<(ev: StoredEvent) => void>();
  private queue: QueuedMessage[] = [];
  private pendingText = new Map<string, string>();
  private pendingReasoning = new Map<string, string>();
  private pendingProgress = new Map<string, string>();
  private coalesceTimer: NodeJS.Timeout | null = null;
  private flushRequested: (() => void) | null = null;

  constructor(row: SessionRow) {
    this.id = row.id;
    this.title = row.title;
    this.workspace = row.workspace;
    this.status = (row.status as SessionStatus) ?? "idle";
    this.providerId = row.provider_id;
    this.modelId = row.model_id;
    this.customAgent = row.custom_agent ?? null;
    this.teamId = row.team_id ?? null;
    this.scheduleId = row.schedule_id ?? null;
    this.channelId = row.channel_id ?? null;
    this.contextWindow = row.context_window;
    this.archived = row.archived === 1;
    this.createdAt = row.created_at;
    this.updatedAt = row.updated_at;
    this.seq = row.last_seq ?? 0;
    this.persistedSeq = row.persisted_seq ?? 0;
    this.usage = { prompt: row.prompt_tokens, completion: row.completion_tokens, total: row.total_tokens };
    this.contextTokens = row.context_tokens ?? 0;
  }

  static fromRow(row: SessionRow): AgentSession {
    return new AgentSession(row);
  }

  setFlushHook(fn: () => void) {
    this.flushRequested = fn;
  }

  /** Restore the dashboard state after loading the persisted event log. */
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

  // ---- events ---------------------------------------------------------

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
    if (event.type === "status") publish({ type: "session_status", sessionId: this.id, status: event.status });
    if (event.type === "title") publish({ type: "title", sessionId: this.id, title: event.title });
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

  get subscriberCount() {
    return this.subscribers.size;
  }

  // ---- state ----------------------------------------------------------

  setStatus(status: SessionStatus) {
    if (this.status === status) return;
    this.status = status;
    this.emit({ type: "status", status });
  }

  setTitle(title: string) {
    if (this.title === title) return;
    this.title = title;
    this.emit({ type: "title", title });
  }

  private userContent(text: string, attachments: Attachment[], injectedContext = ""): string {
    const note = attachments.length
      ? `\n\n[Attached files for this request — read them with file_read before answering]\n${attachments
          .map((a) => `- ${a.path}${a.isDirectory ? "/ (directory)" : ""} (${a.name})`)
          .join("\n")}`
      : "";
    return text + note + (injectedContext.trim() ? `\n\n${injectedContext}` : "");
  }

  /**
   * `injectedContext` is persistent memory appended to the model input only: the transcript keeps
   * the user's own text, and a `memory_context` event makes replay rebuild the same content.
   */
  pushUserMessage(
    text: string,
    attachments: Attachment[] = [],
    injectedContext = "",
    _meta?: { fromAgentId: string; fromName: string },
  ): string {
    const messageId = newId("msg");
    if (injectedContext.trim()) this.emit({ type: "memory_context", messageId, text: injectedContext });
    this.emit({ type: "user_message", messageId, text, attachments });
    this.conversation.push({ role: "user", content: this.userContent(text, attachments, injectedContext) });
    return messageId;
  }

  /** Seed the model context without emitting another user bubble (used by retry). */
  appendUserContent(text: string, attachments: Attachment[] = [], injectedContext = "") {
    this.conversation.push({ role: "user", content: this.userContent(text, attachments, injectedContext) });
  }

  queueMessage(text: string, attachments: Attachment[] = [], retry = false, notify = true): QueuedMessage {
    const item: QueuedMessage = { id: newId("q"), text, attachments, createdAt: Date.now(), retry };
    this.queue.push(item);
    if (notify) this.emitQueue();
    return item;
  }

  takeQueued(): QueuedMessage | undefined {
    const next = this.queue.shift();
    if (next) this.emitQueue();
    return next;
  }

  removeQueued(id: string): boolean {
    const index = this.queue.findIndex((item) => item.id === id);
    if (index === -1) return false;
    this.queue.splice(index, 1);
    this.emitQueue();
    return true;
  }

  clearQueue() {
    if (!this.queue.length) return;
    this.queue = [];
    this.emitQueue();
  }

  queueSnapshot(): QueuedPrompt[] {
    return this.queue.map(({ id, text, attachments, createdAt }) => ({ id, text, attachments, createdAt }));
  }

  private emitQueue() {
    this.emit({ type: "queue", items: this.queueSnapshot() });
  }

  get queuedCount() {
    return this.queue.length;
  }

  abort() {
    this.controller.abort();
    this.clearQueue();
    this.flushDeltas();
  }

  resetAbortController() {
    this.controller = new AbortController();
  }

  addUsage(usage: { promptTokens: number; completionTokens: number; totalTokens: number }) {
    this.usage = {
      prompt: usage.promptTokens > 0 ? usage.promptTokens : this.usage.prompt,
      completion: this.usage.completion + usage.completionTokens,
      total: this.usage.total + (usage.totalTokens || usage.promptTokens + usage.completionTokens),
    };
  }

  /** Drop the in-memory tail after a clear; the event log has already been rewritten. */
  resetAfterClear() {
    this.pending = [];
    this.pendingText.clear();
    this.pendingReasoning.clear();
    this.pendingProgress.clear();
    this.conversation = [];
    this.usage = { prompt: 0, completion: 0, total: 0 };
    this.contextTokens = 0;
    this.contextBeforeTokens = 0;
    this.contextBusy = false;
    this.contextAction = null;
    this.contextLast = null;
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
      customAgent: this.customAgent,
      teamId: this.teamId,
      scheduleId: this.scheduleId,
      channelId: this.channelId,
      contextWindow: this.contextWindow,
      archived: this.archived,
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
      queued: this.queue.length,
      queuedMessages: this.queueSnapshot(),
      attachedFiles: this.attachedFiles,
    };
  }
}

/** Merge adjacent same-stream deltas so one flush writes ~one row per stream, not per token. */
export function mergeRows(rows: StoredEvent[]): StoredEvent[] {
  const out: StoredEvent[] = [];
  for (const row of rows) {
    const prev = out[out.length - 1];
    if (prev && prev.type === row.type && DELTA_TYPES.has(row.type)) {
      try {
        const a = JSON.parse(prev.data);
        const b = JSON.parse(row.data);
        const same =
          row.type === "tool_progress"
            ? a.toolCallId === b.toolCallId && a.stream === b.stream
            : a.messageId === b.messageId;
        if (same) {
          const merged =
            row.type === "tool_progress"
              ? { ...b, chunk: `${a.chunk}${b.chunk}` }
              : { ...b, text: `${a.text}${b.text}` };
          out[out.length - 1] = { seq: row.seq, type: row.type, data: JSON.stringify(merged), ts: row.ts };
          continue;
        }
      } catch {}
    }
    out.push(row);
  }
  return out;
}
