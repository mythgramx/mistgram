import type { ChatMessage } from "../providers/types.ts";
import type {
  AgentEvent,
  ContextLast,
  ContextState,
  MessageView,
  SessionStatus,
  StoredEvent,
} from "../session/events.ts";
import { materialize } from "../session/events.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("subagent-run");
const COALESCE_MS = 16;
const DELTA_TYPES = new Set(["text_delta", "reasoning_delta", "tool_progress"]);

export interface SubAgentRunRow {
  id: string;
  sub_agent: string;
  session_id: string | null;
  task: string;
  status: string;
  workspace: string;
  provider_id: string | null;
  model_id: string | null;
  context_window: number | null;
  output_path: string | null;
  background: number;
  created_at: number;
  updated_at: number;
  last_seq: number;
  persisted_seq: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  error: string | null;
}

/**
 * Live event buffer for one sub-agent run. Mirrors AgentSession: events are appended to RAM and
 * broadcast immediately; a background flush writes coalesced chunks to SQLite every 2 seconds.
 */
export class SubAgentRun {
  id: string;
  subAgent: string;
  sessionId: string | null;
  task: string;
  status: SessionStatus;
  workspace: string;
  providerId: string | null;
  modelId: string | null;
  contextWindow: number | null;
  outputPath: string | null;
  background: boolean;
  createdAt: number;
  updatedAt: number;
  seq = 0;
  persistedSeq = 0;
  pending: StoredEvent[] = [];
  conversation: ChatMessage[] = [];
  usage = { prompt: 0, completion: 0, total: 0 };
  contextTokens = 0;
  contextBeforeTokens = 0;
  contextBusy = false;
  contextAction: "compaction" | "sliding" | null = null;
  contextLast: ContextLast | null = null;
  controller = new AbortController();
  running = false;
  error: string | null = null;

  private subscribers = new Set<(ev: StoredEvent) => void>();
  private pendingText = new Map<string, string>();
  private pendingReasoning = new Map<string, string>();
  private pendingProgress = new Map<string, string>();
  private coalesceTimer: NodeJS.Timeout | null = null;
  private flushRequested: (() => void) | null = null;

  constructor(row: SubAgentRunRow) {
    this.id = row.id;
    this.subAgent = row.sub_agent;
    this.sessionId = row.session_id;
    this.task = row.task;
    this.status = (row.status as SessionStatus) ?? "idle";
    this.workspace = row.workspace;
    this.providerId = row.provider_id;
    this.modelId = row.model_id;
    this.contextWindow = row.context_window;
    this.outputPath = row.output_path;
    this.background = row.background === 1;
    this.createdAt = row.created_at;
    this.updatedAt = row.updated_at;
    this.seq = row.last_seq ?? 0;
    this.persistedSeq = row.persisted_seq ?? 0;
    this.usage = { prompt: row.prompt_tokens, completion: row.completion_tokens, total: row.total_tokens };
    this.error = row.error;
  }

  setFlushHook(fn: () => void) {
    this.flushRequested = fn;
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
    this.flushDeltas();
  }

  resetAbortController() {
    this.controller = new AbortController();
  }

  messages(): MessageView[] {
    return materialize(this.pending);
  }

  snapshot() {
    return {
      id: this.id,
      title: this.subAgent,
      workspace: this.workspace,
      status: this.status,
      providerId: this.providerId,
      modelId: this.modelId,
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
      subAgent: this.subAgent,
      task: this.task,
      background: this.background,
      outputPath: this.outputPath,
      error: this.error,
    };
  }
}
