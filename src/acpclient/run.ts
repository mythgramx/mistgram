import type {
  AgentEvent,
  MessageView,
  SessionStatus,
  StoredEvent,
} from "../session/events.ts";
import { materialize } from "../session/events.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("acpclient-run");
const COALESCE_MS = 16;
const DELTA_TYPES = new Set(["text_delta", "reasoning_delta", "tool_progress"]);

export interface AcpRunRow {
  id: string;
  agent_id: string;
  agent_name: string;
  session_id: string | null;
  task: string;
  status: string;
  workspace: string;
  output_path: string | null;
  background: number;
  created_at: number;
  updated_at: number;
  last_seq: number;
  persisted_seq: number;
  error: string | null;
}

/**
 * Live event buffer for one external ACP agent turn. Same contract as a sub-agent run: events are
 * appended to RAM and broadcast immediately, coalesced deltas flush to SQLite every 2 seconds.
 */
export class AcpRun {
  id: string;
  agentId: string;
  agent: string;
  sessionId: string | null;
  task: string;
  status: SessionStatus;
  workspace: string;
  outputPath: string | null;
  background: boolean;
  createdAt: number;
  updatedAt: number;
  seq = 0;
  persistedSeq = 0;
  pending: StoredEvent[] = [];
  controller = new AbortController();
  running = false;
  error: string | null = null;

  private subscribers = new Set<(ev: StoredEvent) => void>();
  private pendingText = new Map<string, string>();
  private pendingReasoning = new Map<string, string>();
  private pendingProgress = new Map<string, string>();
  private coalesceTimer: NodeJS.Timeout | null = null;
  private flushRequested: (() => void) | null = null;

  constructor(row: AcpRunRow) {
    this.id = row.id;
    this.agentId = row.agent_id;
    this.agent = row.agent_name;
    this.sessionId = row.session_id;
    this.task = row.task;
    this.status = (row.status as SessionStatus) ?? "idle";
    this.workspace = row.workspace;
    this.outputPath = row.output_path;
    this.background = row.background === 1;
    this.createdAt = row.created_at;
    this.updatedAt = row.updated_at;
    this.seq = row.last_seq ?? 0;
    this.persistedSeq = row.persisted_seq ?? 0;
    this.error = row.error;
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
      title: this.agent,
      workspace: this.workspace,
      status: this.status,
      providerId: null,
      modelId: null,
      contextWindow: null,
      archived: false,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      lastSeq: this.seq,
      persistedSeq: this.persistedSeq,
      usage: { prompt: 0, completion: 0, total: 0 },
      contextTokens: 0,
      contextBeforeTokens: 0,
      contextBusy: false,
      contextAction: null,
      contextLast: null,
      running: this.running,
      queued: 0,
      queuedMessages: [],
      acpAgent: this.agent,
      acpAgentId: this.agentId,
      task: this.task,
      background: this.background,
      outputPath: this.outputPath,
      error: this.error,
    };
  }
}
