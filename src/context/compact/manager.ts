import { db } from "../../db/index.ts";
import { publish } from "../../session/bus.ts";
import { eventsToConversation, materialize, withPendingTail, type MessageView } from "../../session/events.ts";
import { mergeRows } from "../../session/session.ts";
import { newId } from "../../util/ids.ts";
import { createLogger } from "../../util/logger.ts";
import { runCompactionAgent, type CompactionAgentInput } from "./agent.ts";
import { ContextRun, type ContextRunRow } from "./run.ts";

const log = createLogger("context");
const FLUSH_INTERVAL_MS = 2000;
const EVENT_LIMIT = 200_000;

export interface ContextRunSummary {
  id: string;
  sessionId: string | null;
  parentKind: string;
  parentId: string | null;
  method: string;
  status: string;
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
}

export interface ContextRunResult {
  summary: string;
  isError: boolean;
}

class ContextRunManager {
  private runs = new Map<string, ContextRun>();
  /** One in-flight load per run id: concurrent callers must share one ContextRun. */
  private loads = new Map<string, Promise<ContextRun | null>>();
  private flushTimer: NodeJS.Timeout | null = null;
  private lastPersistedStatus = new Map<string, string>();

  async init() {
    const rows = await db.all<{ id: string }>("SELECT id FROM context_runs WHERE status = 'running'");
    if (rows.length) {
      await db.exec("UPDATE context_runs SET status = 'interrupted', updated_at = ? WHERE status = 'running'", [Date.now()]);
      log.info(`marked ${rows.length} context run(s) as interrupted after restart`);
    }
    this.flushTimer = setInterval(() => void this.flushAll(), FLUSH_INTERVAL_MS);
    this.flushTimer.unref?.();
  }

  private attach(run: ContextRun) {
    run.setFlushHook(() => void this.flushRun(run).catch(() => {}));
    this.runs.set(run.id, run);
    return run;
  }

  async createRun(input: {
    sessionId: string | null;
    parentKind: "chat" | "subagent" | "team";
    parentId: string | null;
    method: string;
    workspace: string;
    providerId: string | null;
    modelId: string | null;
    contextWindow: number | null;
    inputTokens: number;
    messagesBefore: number;
  }): Promise<ContextRun> {
    const id = newId("ctx");
    const now = Date.now();
    await db.exec(
      `INSERT INTO context_runs(id,session_id,parent_kind,parent_id,method,status,workspace,provider_id,model_id,context_window,input_tokens,summary_tokens,messages_before,messages_after,error,created_at,updated_at,last_seq,persisted_seq)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?,0,NULL,?,?,0,0)`,
      [
        id,
        input.sessionId,
        input.parentKind,
        input.parentId,
        input.method,
        "running",
        input.workspace,
        input.providerId,
        input.modelId,
        input.contextWindow,
        input.inputTokens,
        input.messagesBefore,
        now,
        now,
      ],
    );
    const row = (await db.get<ContextRunRow>("SELECT * FROM context_runs WHERE id = ?", [id]))!;
    const run = this.attach(new ContextRun(row));
    this.publishRun(run);
    return run;
  }

  async getOrLoad(id: string): Promise<ContextRun | null> {
    const existing = this.runs.get(id);
    if (existing) return existing;
    const inFlight = this.loads.get(id);
    if (inFlight) return inFlight;
    const load = this.loadRun(id).finally(() => this.loads.delete(id));
    this.loads.set(id, load);
    return load;
  }

  private async loadRun(id: string): Promise<ContextRun | null> {
    const row = await db.get<ContextRunRow>("SELECT * FROM context_runs WHERE id = ?", [id]);
    if (!row) return null;
    const events = await db.all<{ seq: number; type: string; data: string; ts: number }>(
      "SELECT seq, type, data, ts FROM context_events WHERE run_id = ? ORDER BY seq ASC LIMIT ?",
      [id, EVENT_LIMIT],
    );
    const concurrent = this.runs.get(id);
    if (concurrent) return concurrent;
    const run = new ContextRun(row);
    run.conversation = eventsToConversation(events);
    return this.attach(run);
  }

  async startRun(run: ContextRun, input: CompactionAgentInput): Promise<ContextRunResult> {
    run.running = true;
    run.resetAbortController();
    run.setStatus("running");
    this.publishRun(run);

    let summary = "";
    let isError = false;

    try {
      summary = await runCompactionAgent(run, input);
      run.summaryTokens = Math.ceil(summary.length / 4);
      run.setStatus("idle");
    } catch (err) {
      const message = (err as Error)?.message ?? String(err);
      const aborted = (err as Error)?.name === "AbortError" || run.controller.signal.aborted;
      isError = true;
      run.error = aborted ? null : message;
      if (!aborted) run.emit({ type: "error", message });
      run.setStatus(aborted ? "aborted" : "error");
    } finally {
      run.running = false;
      run.flushDeltas();
      await this.flushRun(run, true).catch((err) => log.error(`flush failed for ${run.id}: ${(err as Error).message}`));
      this.publishRun(run);
    }

    return { summary, isError };
  }

  async snapshot(id: string) {
    const run = await this.getOrLoad(id);
    if (!run) return null;
    const persisted = await db.all<{ seq: number; type: string; data: string; ts: number }>(
      "SELECT seq, type, data, ts FROM context_events WHERE run_id = ? ORDER BY seq ASC LIMIT ?",
      [id, EVENT_LIMIT],
    );
    const messages: MessageView[] = materialize(withPendingTail(persisted, run.pending));
    return { session: run.snapshot(), messages, lastSeq: run.seq, persistedSeq: run.persistedSeq };
  }

  async listBySession(sessionId: string): Promise<ContextRunSummary[]> {
    const rows = await db.all<ContextRunRow>(
      `SELECT id, session_id, parent_kind, parent_id, method, status, provider_id, model_id, context_window,
              input_tokens, summary_tokens, messages_before, messages_after, error, created_at, updated_at
       FROM context_runs WHERE session_id = ? ORDER BY created_at DESC LIMIT 200`,
      [sessionId],
    );
    return rows.map((row) => {
      const live = this.runs.get(row.id);
      return {
        id: row.id,
        sessionId: row.session_id,
        parentKind: live?.parentKind ?? row.parent_kind,
        parentId: live?.parentId ?? row.parent_id,
        method: live?.method ?? row.method,
        status: live?.status ?? row.status,
        providerId: live?.providerId ?? row.provider_id,
        modelId: live?.modelId ?? row.model_id,
        contextWindow: live?.contextWindow ?? row.context_window,
        inputTokens: live?.inputTokens ?? row.input_tokens,
        summaryTokens: live?.summaryTokens ?? row.summary_tokens,
        messagesBefore: live?.messagesBefore ?? row.messages_before,
        messagesAfter: live?.messagesAfter ?? row.messages_after,
        error: live?.error ?? row.error,
        createdAt: row.created_at,
        updatedAt: live?.updatedAt ?? row.updated_at,
      };
    });
  }

  async abort(id: string): Promise<boolean> {
    const run = await this.getOrLoad(id);
    if (!run) return false;
    run.abort();
    run.setStatus("aborted");
    await this.flushRun(run, true).catch(() => {});
    this.publishRun(run);
    return true;
  }

  async flushRun(run: ContextRun, force = false) {
    run.flushDeltas();
    const statusChanged = this.lastPersistedStatus.get(run.id) !== run.status;
    if (!run.pending.length && !statusChanged && !force) return;
    // Keep the rows in RAM until the write commits so a concurrent snapshot still sees them.
    const pendingRows = run.pending.slice();
    const rows = mergeRows(pendingRows);
    const flushed = new Set(pendingRows);
    const lastSeq = pendingRows.length ? pendingRows[pendingRows.length - 1].seq : run.persistedSeq;
    try {
      await db.flushContext(run.id, rows, lastSeq, {
        status: run.status,
        tokens: run.usage,
        inputTokens: run.inputTokens,
        summaryTokens: run.summaryTokens,
        messagesAfter: run.messagesAfter,
        error: run.error,
      });
      run.pending = run.pending.filter((row) => !flushed.has(row));
      run.persistedSeq = Math.max(run.persistedSeq, lastSeq);
      this.lastPersistedStatus.set(run.id, run.status);
    } catch (err) {
      log.error(`flush failed for ${run.id}: ${(err as Error).message}`);
      throw err;
    }
  }

  async flushAll() {
    await Promise.all([...this.runs.values()].map((run) => this.flushRun(run).catch(() => {})));
  }

  async shutdown() {
    if (this.flushTimer) clearInterval(this.flushTimer);
    await this.flushAll();
  }

  private publishRun(run: ContextRun) {
    publish({
      type: "context_run",
      sessionId: run.sessionId ?? undefined,
      runId: run.id,
      method: run.method,
      status: run.status,
    });
  }
}

export const contextRunManager = new ContextRunManager();
