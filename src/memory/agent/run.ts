import type { ChatMessage } from "../../providers/types.ts";
import type { AgentEvent, MessageView, SessionStatus, StoredEvent } from "../../session/events.ts";
import { materialize } from "../../session/events.ts";
import { createLogger } from "../../util/logger.ts";

const log = createLogger("memory-run");
const COALESCE_MS = 16;
const DELTA_TYPES = new Set(["text_delta", "reasoning_delta", "tool_progress"]);

export type MemoryRunTrigger = "timer" | "manual";

export interface MemoryRunRow {
  id: string;
  session_id: string | null;
  trigger: string;
  status: string;
  workspace: string;
  provider_id: string | null;
  model_id: string | null;
  context_window: number | null;
  interval_minutes: number | null;
  input_messages: number;
  report: string | null;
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
 * Live event buffer for one memory-agent run. Same contract as a chat session: events are
 * appended to RAM and broadcast immediately, a 2 s flush writes coalesced chunks to SQLite,
 * and the RAM tail is cleared only after the write commits. A browser refresh re-reads the
 * snapshot, so an in-flight run is never lost.
 */
export class MemoryRun {
  id: string;
  sessionId: string | null;
  trigger: MemoryRunTrigger;
  status: SessionStatus;
  workspace: string;
  providerId: string | null;
  modelId: string | null;
  contextWindow: number | null;
  intervalMinutes: number | null;
  inputMessages: number;
  report: string | null;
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
  private pendingProgress = new Map<string, string>();
  private coalesceTimer: NodeJS.Timeout | null = null;
  private flushRequested: (() => void) | null = null;

  constructor(row: MemoryRunRow) {
    this.id = row.id;
    this.sessionId = row.session_id;
    this.trigger = row.trigger === "manual" ? "manual" : "timer";
    this.status = (row.status as SessionStatus) ?? "idle";
    this.workspace = row.workspace;
    this.providerId = row.provider_id;
    this.modelId = row.model_id;
    this.contextWindow = row.context_window;
    this.intervalMinutes = row.interval_minutes;
    this.inputMessages = row.input_messages ?? 0;
    this.report = row.report;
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
      title: "Memory agent",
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
      contextTokens: 0,
      contextBeforeTokens: 0,
      contextBusy: false,
      contextAction: null,
      contextLast: null,
      running: this.running,
      queued: 0,
      queuedMessages: [],
      sessionId: this.sessionId,
      trigger: this.trigger,
      intervalMinutes: this.intervalMinutes,
      inputMessages: this.inputMessages,
      report: this.report,
      error: this.error,
    };
  }
}
