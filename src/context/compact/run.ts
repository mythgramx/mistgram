import type { ChatMessage } from "../../providers/types.ts";
import type { AgentEvent, MessageView, SessionStatus, StoredEvent } from "../../session/events.ts";
import { materialize } from "../../session/events.ts";
import { createLogger } from "../../util/logger.ts";

const log = createLogger("context-run");
const COALESCE_MS = 16;
const DELTA_TYPES = new Set(["text_delta", "reasoning_delta", "tool_progress"]);

export interface ContextRunRow {
  id: string;
  session_id: string | null;
  parent_kind: string;
  parent_id: string | null;
  method: string;
  status: string;
  workspace: string;
  provider_id: string | null;
  model_id: string | null;
  context_window: number | null;
  input_tokens: number;
  summary_tokens: number;
  messages_before: number;
  messages_after: number;
  error: string | null;
  created_at: number;
  updated_at: number;
  last_seq: number;
  persisted_seq: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

/**
 * Live event buffer for one context-management agent run. Mirrors AgentSession so the summary
 * agent's reasoning and output stream to the UI through the normal snapshot + SSE path.
 */
export class ContextRun {
  id: string;
  sessionId: string | null;
  parentKind: string;
  parentId: string | null;
  method: string;
  status: SessionStatus;
  workspace: string;
  providerId: string | null;
  modelId: string | null;
  contextWindow: number | null;
  inputTokens: number;
  summaryTokens: number;
  messagesBefore: number;
  messagesAfter: number;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  seq = 0;
  persistedSeq = 0;
  pending: StoredEvent[] = [];
  conversation: ChatMessage[] = [];
  usage = { prompt: 0, completion: 0, total: 0 };
  controller = new AbortController();
  running = false;

  private subscribers = new Set<(ev: StoredEvent) => void>();
  private pendingText = new Map<string, string>();
  private pendingReasoning = new Map<string, string>();
  private coalesceTimer: NodeJS.Timeout | null = null;
  private flushRequested: (() => void) | null = null;

  constructor(row: ContextRunRow) {
    this.id = row.id;
    this.sessionId = row.session_id;
    this.parentKind = row.parent_kind;
    this.parentId = row.parent_id;
    this.method = row.method;
    this.status = (row.status as SessionStatus) ?? "idle";
    this.workspace = row.workspace;
    this.providerId = row.provider_id;
    this.modelId = row.model_id;
    this.contextWindow = row.context_window;
    this.inputTokens = row.input_tokens;
    this.summaryTokens = row.summary_tokens;
    this.messagesBefore = row.messages_before;
    this.messagesAfter = row.messages_after;
    this.error = row.error;
    this.createdAt = row.created_at;
    this.updatedAt = row.updated_at;
    this.seq = row.last_seq ?? 0;
    this.persistedSeq = row.persisted_seq ?? 0;
    this.usage = { prompt: row.prompt_tokens, completion: row.completion_tokens, total: row.total_tokens };
  }

  setFlushHook(fn: () => void) {
    this.flushRequested = fn;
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
    this.emitRaw(event);
  }

  delta(kind: "text" | "reasoning", messageId: string, text: string) {
    if (!text) return;
    const map = kind === "text" ? this.pendingText : this.pendingReasoning;
    map.set(messageId, (map.get(messageId) ?? "") + text);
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
      title: "Context compaction",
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
      running: this.running,
      queued: 0,
      queuedMessages: [],
      method: this.method,
      parentKind: this.parentKind,
      parentId: this.parentId,
      inputTokens: this.inputTokens,
      summaryTokens: this.summaryTokens,
      messagesBefore: this.messagesBefore,
      messagesAfter: this.messagesAfter,
      error: this.error,
    };
  }
}
