import { stat } from "node:fs/promises";
import { datadir } from "../../datadir/index.ts";
import { db } from "../../db/index.ts";
import { publish } from "../../session/bus.ts";
import { materialize, withPendingTail, type MessageView } from "../../session/events.ts";
import { manager as sessionManager } from "../../session/manager.ts";
import { mergeRows } from "../../session/session.ts";
import { killSessionShells } from "../../tools/index.ts";
import { newId } from "../../util/ids.ts";
import { createLogger } from "../../util/logger.ts";
import { listMemories } from "../index.ts";
import { buildMemoryAgentPrompt, runMemoryAgent } from "./agent.ts";
import { MemoryRun, type MemoryRunRow, type MemoryRunTrigger } from "./run.ts";
import { loadMemoryAgentSettings, type MemoryAgentSettings } from "./settings.ts";

const log = createLogger("memory-agent");
const FLUSH_INTERVAL_MS = 2000;
const EVENT_LIMIT = 200_000;
const MAX_TIMEOUT_MS = 2_147_483_000;

export interface MemoryRunSummary {
  id: string;
  sessionId: string | null;
  trigger: MemoryRunTrigger;
  status: string;
  providerId: string | null;
  modelId: string | null;
  contextWindow: number | null;
  intervalMinutes: number | null;
  inputMessages: number;
  report: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryAgentFileSummary {
  filename: string;
  description: string;
  size: number;
  updatedAt: number;
}

export interface MemoryAgentStatus {
  enabled: boolean;
  intervalMinutes: number;
  armed: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastUserInputAt: number | null;
  running: boolean;
  runId: string | null;
  providerId: string | null;
  modelId: string | null;
  memoryDir: string;
  files: MemoryAgentFileSummary[];
  runs: MemoryRunSummary[];
}

interface ScheduleRow {
  session_id: string;
  last_user_input_at: number | null;
  last_run_at: number | null;
  next_run_at: number | null;
  armed: number;
}

interface ScheduleState {
  sessionId: string;
  lastUserInputAt: number | null;
  lastRunAt: number | null;
  nextRunAt: number | null;
  armed: boolean;
}

/**
 * A scheduled pass only runs when the user sent something since the last pass. A finished run
 * never re-arms itself; only a new user message does.
 */
export function shouldRunScheduledPass(state: { lastUserInputAt: number | null; lastRunAt: number | null }): boolean {
  if (state.lastUserInputAt == null) return false;
  return state.lastRunAt == null || state.lastUserInputAt > state.lastRunAt;
}

/**
 * Owns the background memory agent: one SQLite-backed event stream per run (RAM buffer, 2 s
 * flush) plus the per-chat idle timer. The timer is armed by a user message, fires once after
 * the configured interval, and is only re-armed by the next user message — a finished run never
 * schedules itself again.
 */
class MemoryAgentManager {
  private runs = new Map<string, MemoryRun>();
  /** One in-flight load per run id: concurrent callers must share one MemoryRun. */
  private loads = new Map<string, Promise<MemoryRun | null>>();
  private schedules = new Map<string, ScheduleState>();
  private timers = new Map<string, NodeJS.Timeout>();
  private flushTimer: NodeJS.Timeout | null = null;
  private lastPersistedStatus = new Map<string, string>();

  async init() {
    const interrupted = await db.all<{ id: string }>("SELECT id FROM memory_runs WHERE status = 'running'");
    if (interrupted.length) {
      await db.exec("UPDATE memory_runs SET status = 'interrupted', updated_at = ? WHERE status = 'running'", [Date.now()]);
      log.info(`marked ${interrupted.length} memory run(s) as interrupted after restart`);
    }
    this.flushTimer = setInterval(() => void this.flushAll(), FLUSH_INTERVAL_MS);
    this.flushTimer.unref?.();
    await this.restoreSchedules().catch((err) => log.warn(`schedules not restored: ${(err as Error).message}`));
  }

  // ---- schedule -------------------------------------------------------

  private async restoreSchedules() {
    const rows = await db.all<ScheduleRow>("SELECT * FROM memory_schedules");
    const settings = await loadMemoryAgentSettings();
    for (const row of rows) {
      const state: ScheduleState = {
        sessionId: row.session_id,
        lastUserInputAt: row.last_user_input_at ?? null,
        lastRunAt: row.last_run_at ?? null,
        nextRunAt: row.next_run_at ?? null,
        armed: row.armed === 1,
      };
      this.schedules.set(state.sessionId, state);
      if (!state.armed) continue;
      if (!settings.enabled || !shouldRunScheduledPass(state)) {
        state.armed = false;
        state.nextRunAt = null;
        await this.persist(state);
        continue;
      }
      if (state.nextRunAt == null) {
        state.nextRunAt = (state.lastUserInputAt ?? Date.now()) + settings.intervalMinutes * 60_000;
      }
      this.schedule(state);
    }
  }

  /** A user message starts (or restarts) the idle timer for this chat. */
  async noteUserInput(sessionId: string) {
    const settings = await loadMemoryAgentSettings();
    const state = this.schedules.get(sessionId) ?? {
      sessionId,
      lastUserInputAt: null,
      lastRunAt: null,
      nextRunAt: null,
      armed: false,
    };
    state.lastUserInputAt = Date.now();
    if (!settings.enabled) {
      state.armed = false;
      state.nextRunAt = null;
      this.schedules.set(sessionId, state);
      this.clearTimer(sessionId);
      await this.persist(state);
      return;
    }
    state.armed = true;
    state.nextRunAt = state.lastUserInputAt + settings.intervalMinutes * 60_000;
    this.schedules.set(sessionId, state);
    await this.persist(state);
    this.schedule(state);
  }

  /** Re-read the settings after Settings → Memory changes. */
  async refreshSettings() {
    const settings = await loadMemoryAgentSettings();
    if (!settings.enabled) {
      for (const sessionId of Array.from(this.timers.keys())) this.clearTimer(sessionId);
      for (const state of this.schedules.values()) {
        if (!state.armed) continue;
        state.armed = false;
        state.nextRunAt = null;
        await this.persist(state);
      }
      return;
    }
    for (const state of this.schedules.values()) {
      if (!state.armed) continue;
      state.nextRunAt = (state.lastUserInputAt ?? Date.now()) + settings.intervalMinutes * 60_000;
      await this.persist(state);
      this.schedule(state);
    }
  }

  /** Drop the timer when a chat is deleted. */
  async forget(sessionId: string) {
    this.clearTimer(sessionId);
    this.schedules.delete(sessionId);
    await db.exec("DELETE FROM memory_schedules WHERE session_id = ?", [sessionId]).catch(() => {});
  }

  private schedule(state: ScheduleState) {
    this.clearTimer(state.sessionId);
    if (!state.armed || state.nextRunAt == null) return;
    const delay = Math.max(0, Math.min(state.nextRunAt - Date.now(), MAX_TIMEOUT_MS));
    const timer = setTimeout(() => void this.fire(state.sessionId), delay);
    timer.unref?.();
    this.timers.set(state.sessionId, timer);
  }

  private clearTimer(sessionId: string) {
    const timer = this.timers.get(sessionId);
    if (!timer) return;
    clearTimeout(timer);
    this.timers.delete(sessionId);
  }

  private async persist(state: ScheduleState) {
    await db
      .exec(
        `INSERT OR REPLACE INTO memory_schedules(session_id,last_user_input_at,last_run_at,next_run_at,armed,updated_at)
         VALUES (?,?,?,?,?,?)`,
        [
          state.sessionId,
          state.lastUserInputAt,
          state.lastRunAt,
          state.nextRunAt,
          state.armed ? 1 : 0,
          Date.now(),
        ],
      )
      .catch((err) => log.warn(`schedule not saved for ${state.sessionId}: ${(err as Error).message}`));
  }

  private async fire(sessionId: string) {
    this.timers.delete(sessionId);
    const state = this.schedules.get(sessionId);
    if (!state?.armed) return;
    state.armed = false;
    state.nextRunAt = null;
    await this.persist(state);
    const settings = await loadMemoryAgentSettings();
    if (!settings.enabled) return;
    // Nothing new since the last run: wait for the next user message.
    if (!shouldRunScheduledPass(state)) return;
    await this.runForSession(sessionId, "timer").catch((err) =>
      log.error(`memory run failed for ${sessionId}: ${(err as Error).message}`),
    );
  }

  // ---- runs -----------------------------------------------------------

  private attach(run: MemoryRun) {
    run.setFlushHook(() => void this.flushRun(run).catch(() => {}));
    this.runs.set(run.id, run);
    return run;
  }

  async createRun(input: {
    sessionId: string;
    trigger: MemoryRunTrigger;
    workspace: string;
    providerId: string | null;
    modelId: string | null;
    contextWindow: number | null;
    intervalMinutes: number;
    inputMessages: number;
  }): Promise<MemoryRun> {
    const id = newId("mem");
    const now = Date.now();
    await db.exec(
      `INSERT INTO memory_runs(id,session_id,trigger,status,workspace,provider_id,model_id,context_window,interval_minutes,input_messages,report,error,created_at,updated_at,last_seq,persisted_seq,prompt_tokens,completion_tokens,total_tokens)
       VALUES (?,?,?,?,?,?,?,?,?,?,NULL,NULL,?,?,0,0,0,0,0)`,
      [
        id,
        input.sessionId,
        input.trigger,
        "running",
        input.workspace,
        input.providerId,
        input.modelId,
        input.contextWindow,
        input.intervalMinutes,
        input.inputMessages,
        now,
        now,
      ],
    );
    const row = (await db.get<MemoryRunRow>("SELECT * FROM memory_runs WHERE id = ?", [id]))!;
    const run = this.attach(new MemoryRun(row));
    this.publishRun(run);
    return run;
  }

  /**
   * Start a run for one chat. The main agent is never touched: the conversation is copied at
   * this moment and the run has its own abort controller.
   */
  async runForSession(sessionId: string, trigger: MemoryRunTrigger = "timer"): Promise<MemoryRun | null> {
    const settings = await loadMemoryAgentSettings();
    if (!settings.enabled) return null;
    const active = [...this.runs.values()].find((run) => run.sessionId === sessionId && run.running);
    if (active) return active;
    const session = await sessionManager.getOrLoad(sessionId).catch(() => null);
    if (!session || session.archived) return null;
    if (!session.conversation.some((message) => message.role === "user")) return null;

    const run = await this.createRun({
      sessionId,
      trigger,
      workspace: session.workspace,
      providerId: session.providerId,
      modelId: session.modelId,
      contextWindow: session.contextWindow,
      intervalMinutes: settings.intervalMinutes,
      inputMessages: session.conversation.length,
    });

    const state = this.schedules.get(sessionId) ?? {
      sessionId,
      lastUserInputAt: null,
      lastRunAt: null,
      nextRunAt: null,
      armed: false,
    };
    state.lastRunAt = Date.now();
    this.schedules.set(sessionId, state);
    await this.persist(state);

    void this.startRun(run, sessionId, settings).catch((err) =>
      log.error(`memory run ${run.id} crashed: ${(err as Error).message}`),
    );
    return run;
  }

  private async startRun(run: MemoryRun, sessionId: string, settings: MemoryAgentSettings) {
    run.running = true;
    run.resetAbortController();
    run.setStatus("running");
    this.publishRun(run);

    try {
      const session = await sessionManager.getOrLoad(sessionId);
      if (!session) throw new Error("Chat not found.");
      // Same provider, model, reasoning effort and temperature as the main agent.
      const opts = await sessionManager.resolveOptions(session);
      run.providerId = opts.provider.id;
      run.modelId = opts.model.id;
      if (opts.model.contextWindow) run.contextWindow = opts.model.contextWindow;
      const systemPrompt = await buildMemoryAgentPrompt(session.workspace, datadir.memory);
      const report = await runMemoryAgent(run, {
        provider: opts.provider,
        model: opts.model,
        reasoningEffort: opts.reasoningEffort ?? null,
        temperature: opts.temperature ?? null,
        maxTokens: opts.maxTokens ?? null,
        systemPrompt,
        // The full conversation, system prompt excluded, copied so a live run cannot mutate it.
        conversation: [...session.conversation],
        memoryDir: datadir.memory,
        workspace: session.workspace,
        trigger: run.trigger,
        intervalMinutes: run.intervalMinutes ?? settings.intervalMinutes,
      });
      run.report = report || null;
      run.setStatus("idle");
    } catch (err) {
      const message = (err as Error)?.message ?? String(err);
      const aborted = (err as Error)?.name === "AbortError" || run.controller.signal.aborted;
      run.error = aborted ? null : message;
      if (!aborted) run.emit({ type: "error", message });
      run.setStatus(aborted ? "aborted" : "error");
    } finally {
      run.running = false;
      run.flushDeltas();
      killSessionShells(run.id);
      await this.flushRun(run, true).catch((err) => log.error(`flush failed for ${run.id}: ${(err as Error).message}`));
      this.publishRun(run);
    }
  }

  async getOrLoad(id: string): Promise<MemoryRun | null> {
    const existing = this.runs.get(id);
    if (existing) return existing;
    const inFlight = this.loads.get(id);
    if (inFlight) return inFlight;
    const load = this.loadRun(id).finally(() => this.loads.delete(id));
    this.loads.set(id, load);
    return load;
  }

  private async loadRun(id: string): Promise<MemoryRun | null> {
    const row = await db.get<MemoryRunRow>("SELECT * FROM memory_runs WHERE id = ?", [id]);
    if (!row) return null;
    const concurrent = this.runs.get(id);
    if (concurrent) return concurrent;
    return this.attach(new MemoryRun(row));
  }

  async snapshot(id: string) {
    const run = await this.getOrLoad(id);
    if (!run) return null;
    const persisted = await db.all<{ seq: number; type: string; data: string; ts: number }>(
      "SELECT seq, type, data, ts FROM memory_events WHERE run_id = ? ORDER BY seq ASC LIMIT ?",
      [id, EVENT_LIMIT],
    );
    const messages: MessageView[] = materialize(withPendingTail(persisted, run.pending));
    return { session: run.snapshot(), messages, lastSeq: run.seq, persistedSeq: run.persistedSeq };
  }

  async listBySession(sessionId: string): Promise<MemoryRunSummary[]> {
    const rows = await db.all<MemoryRunRow>(
      `SELECT id, session_id, trigger, status, provider_id, model_id, context_window, interval_minutes,
              input_messages, report, error, created_at, updated_at
       FROM memory_runs WHERE session_id = ? ORDER BY created_at DESC LIMIT 100`,
      [sessionId],
    );
    return rows.map((row) => {
      const live = this.runs.get(row.id);
      return {
        id: row.id,
        sessionId: row.session_id,
        trigger: live?.trigger ?? (row.trigger === "manual" ? "manual" : "timer"),
        status: live?.status ?? row.status,
        providerId: live?.providerId ?? row.provider_id,
        modelId: live?.modelId ?? row.model_id,
        contextWindow: live?.contextWindow ?? row.context_window,
        intervalMinutes: live?.intervalMinutes ?? row.interval_minutes,
        inputMessages: live?.inputMessages ?? row.input_messages,
        report: live?.report ?? row.report,
        error: live?.error ?? row.error,
        createdAt: row.created_at,
        updatedAt: live?.updatedAt ?? row.updated_at,
      };
    });
  }

  async status(sessionId: string): Promise<MemoryAgentStatus> {
    const settings = await loadMemoryAgentSettings();
    const state = this.schedules.get(sessionId) ?? null;
    const active = [...this.runs.values()].find((run) => run.sessionId === sessionId && run.running) ?? null;
    const runs = await this.listBySession(sessionId);
    const files = await this.memoryFiles();
    const last = runs[0] ?? null;
    return {
      enabled: settings.enabled,
      intervalMinutes: settings.intervalMinutes,
      armed: Boolean(state?.armed),
      nextRunAt: state?.nextRunAt ?? null,
      lastRunAt: state?.lastRunAt ?? null,
      lastUserInputAt: state?.lastUserInputAt ?? null,
      running: Boolean(active),
      runId: active?.id ?? last?.id ?? null,
      providerId: active?.providerId ?? last?.providerId ?? null,
      modelId: active?.modelId ?? last?.modelId ?? null,
      memoryDir: datadir.memory,
      files,
      runs,
    };
  }

  private async memoryFiles(): Promise<MemoryAgentFileSummary[]> {
    const memories = await listMemories().catch(() => []);
    const files: MemoryAgentFileSummary[] = [];
    for (const memory of memories) {
      const info = await stat(memory.file).catch(() => null);
      if (!info?.isFile()) continue;
      files.push({
        filename: memory.filename,
        description: memory.description,
        size: info.size,
        updatedAt: info.mtimeMs,
      });
    }
    return files;
  }

  async abort(id: string): Promise<boolean> {
    const run = await this.getOrLoad(id);
    if (!run) return false;
    run.abort();
    run.setStatus("aborted");
    killSessionShells(id);
    await this.flushRun(run, true).catch(() => {});
    this.publishRun(run);
    return true;
  }

  async flushRun(run: MemoryRun, force = false) {
    run.flushDeltas();
    const statusChanged = this.lastPersistedStatus.get(run.id) !== run.status;
    if (!run.pending.length && !statusChanged && !force) return;
    // Keep the rows in RAM until the write commits so a concurrent snapshot still sees them.
    const pendingRows = run.pending.slice();
    const rows = mergeRows(pendingRows);
    const flushed = new Set(pendingRows);
    const lastSeq = pendingRows.length ? pendingRows[pendingRows.length - 1].seq : run.persistedSeq;
    try {
      await db.flushMemory(run.id, rows, lastSeq, {
        status: run.status,
        tokens: run.usage,
        report: run.report,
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
    for (const sessionId of Array.from(this.timers.keys())) this.clearTimer(sessionId);
    await this.flushAll();
    for (const run of this.runs.values()) killSessionShells(run.id);
  }

  private publishRun(run: MemoryRun) {
    publish({
      type: "memory_run",
      sessionId: run.sessionId ?? undefined,
      runId: run.id,
      status: run.status,
    });
  }
}

export const memoryAgentManager = new MemoryAgentManager();
