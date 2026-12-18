import type { SessionUpdate, ToolCallContent } from "@agentclientprotocol/sdk";
import { datadir } from "../datadir/index.ts";
import { db } from "../db/index.ts";
import { publish } from "../session/bus.ts";
import {
  materialize,
  withPendingTail,
  type AgentEvent,
  type MessageView,
} from "../session/events.ts";
import { mergeRows } from "../session/session.ts";
import { Mutex } from "../util/async.ts";
import { newId } from "../util/ids.ts";
import { createLogger } from "../util/logger.ts";
import { AcpConnection, contentText } from "./connection.ts";
import { AcpRun, type AcpRunRow } from "./run.ts";
import {
  acpOutputPath,
  clearAcpSession,
  deleteAcpAgent,
  getAcpAgent,
  getAcpSession,
  listAcpAgents,
  setAcpAgentStatus,
  setAcpSession,
  writeAcpOutput,
} from "./store.ts";
import type { AcpAgentRecord, AcpAgentView, AcpCallResult, AcpRunSummary } from "./types.ts";

const log = createLogger("acpclient");
const FLUSH_INTERVAL_MS = 2000;
const EVENT_LIMIT = 200_000;

interface RunState {
  messageId: string | null;
  acpMessageId: string | null;
  output: string;
  toolNames: Map<string, string>;
  toolText: Map<string, string>;
}

interface ExecuteResult {
  output: string;
  isError: boolean;
}

function toolOutputText(update: {
  content?: ToolCallContent[] | null;
  rawOutput?: unknown;
}): string {
  const parts: string[] = [];
  for (const item of update.content ?? []) {
    if (item.type === "content") parts.push(contentText(item.content));
    else if (item.type === "diff") parts.push(`${item.path}\n${item.newText ?? ""}`.trim());
    else if (item.type === "terminal") parts.push(`[terminal ${item.terminalId}]`);
  }
  const text = parts.filter(Boolean).join("\n").trim();
  if (text) return text;
  if (update.rawOutput === undefined || update.rawOutput === null) return "";
  return typeof update.rawOutput === "string" ? update.rawOutput : JSON.stringify(update.rawOutput, null, 2);
}

/**
 * Owns the external ACP agents: their processes, their per-chat sessions and their run logs.
 * A run is a normal event stream, so the chat panel can replay and follow it exactly like a
 * sub-agent run.
 */
class AcpAgentManager {
  private connections = new Map<string, AcpConnection>();
  private connecting = new Map<string, Promise<AcpConnection>>();
  private runs = new Map<string, AcpRun>();
  private loads = new Map<string, Promise<AcpRun | null>>();
  private completions = new Map<string, Promise<AcpCallResult>>();
  /** `${sessionId}\u0000${agentId}` → the run currently prompting that ACP session. */
  private active = new Map<string, AcpRun>();
  private locks = new Map<string, Mutex>();
  private flushTimer: NodeJS.Timeout | null = null;
  private lastPersistedStatus = new Map<string, string>();

  async init() {
    const rows = await db.all<{ id: string }>("SELECT id FROM acp_runs WHERE status = 'running'");
    if (rows.length) {
      await db.exec("UPDATE acp_runs SET status = 'interrupted', updated_at = ? WHERE status = 'running'", [Date.now()]);
      log.info(`marked ${rows.length} ACP run(s) as interrupted after restart`);
    }
    // A stored "connected" state cannot survive a restart: no process is attached yet.
    await db.exec("UPDATE acp_agents SET status = 'disconnected', status_message = NULL WHERE status = 'connected'");
    this.flushTimer = setInterval(() => void this.flushAll(), FLUSH_INTERVAL_MS);
    this.flushTimer.unref?.();
  }

  private lockFor(sessionId: string, agentId: string): Mutex {
    const key = `${sessionId}\u0000${agentId}`;
    let lock = this.locks.get(key);
    if (!lock) {
      lock = new Mutex();
      this.locks.set(key, lock);
    }
    return lock;
  }

  // ---- connections ------------------------------------------------------

  async connect(agentId: string): Promise<AcpConnection> {
    const existing = this.connections.get(agentId);
    if (existing?.alive) return existing;
    if (existing) {
      this.connections.delete(agentId);
      await existing.close().catch(() => {});
    }
    const pending = this.connecting.get(agentId);
    if (pending) return pending;

    const promise = (async () => {
      const record = await getAcpAgent(agentId);
      if (!record) {
        throw new Error(`ACP agent “${agentId}” was not found. Use list_available_acp_agents to get an exact id.`);
      }
      const connection = new AcpConnection({
        id: record.id,
        name: record.name,
        command: record.command,
        args: record.args,
        env: record.env,
        cwd: record.cwd,
      });
      try {
        await connection.start(record.cwd ?? datadir.defaultWorkspace);
      } catch (err) {
        await connection.close().catch(() => {});
        const message = (err as Error).message;
        await setAcpAgentStatus(record.id, "error", { message });
        throw err;
      }
      this.connections.set(record.id, connection);
      await setAcpAgentStatus(record.id, "connected", {
        version: connection.agentVersion,
        protocol: connection.protocolVersion,
      });
      return connection;
    })();

    this.connecting.set(agentId, promise);
    try {
      return await promise;
    } finally {
      this.connecting.delete(agentId);
    }
  }

  async disconnect(agentId: string): Promise<void> {
    const connection = this.connections.get(agentId);
    this.connections.delete(agentId);
    if (connection) await connection.close().catch(() => {});
    await setAcpAgentStatus(agentId, "disconnected");
  }

  async remove(agentId: string): Promise<void> {
    await this.abortRunsOfAgent(agentId);
    await this.disconnect(agentId);
    await deleteAcpAgent(agentId);
    for (const [id, run] of this.runs) {
      if (run.agentId === agentId) this.runs.delete(id);
    }
    log.info(`removed ACP agent ${agentId}`);
  }

  async list(): Promise<AcpAgentView[]> {
    const records = await listAcpAgents();
    return records.map((record) => ({
      ...record,
      connected: this.connections.get(record.id)?.alive ?? false,
      runningRuns: [...this.runs.values()].filter((run) => run.agentId === record.id && run.running).length,
    }));
  }

  async get(agentId: string): Promise<AcpAgentRecord | null> {
    return getAcpAgent(agentId);
  }

  // ---- sessions ---------------------------------------------------------

  private async sessionFor(
    connection: AcpConnection,
    sessionId: string,
    agentId: string,
    workspace: string,
  ): Promise<string> {
    const stored = await getAcpSession(sessionId, agentId);
    if (stored && stored.cwd === workspace) return stored.acpSessionId;
    if (stored) await clearAcpSession(sessionId, agentId);
    const acpSessionId = await connection.newSession(workspace);
    await setAcpSession(sessionId, agentId, acpSessionId, workspace);
    return acpSessionId;
  }

  /** Drop the stored conversation so the next call starts a fresh ACP session. */
  async resetSession(sessionId: string, agentId: string): Promise<boolean> {
    const key = `${sessionId}\u0000${agentId}`;
    const active = this.active.get(key);
    if (active) {
      active.abort();
      await this.completions.get(active.id)?.catch(() => {});
    }
    const stored = await getAcpSession(sessionId, agentId);
    const connection = this.connections.get(agentId);
    if (stored && connection?.alive) await connection.closeSession(stored.acpSessionId);
    await clearAcpSession(sessionId, agentId);
    return Boolean(stored);
  }

  // ---- runs -------------------------------------------------------------

  private async createRun(input: {
    agent: AcpAgentRecord;
    sessionId: string;
    task: string;
    workspace: string;
    background: boolean;
  }): Promise<AcpRun> {
    const id = newId("run");
    const now = Date.now();
    await db.exec(
      `INSERT INTO acp_runs(id,agent_id,agent_name,session_id,task,status,workspace,output_path,background,created_at,updated_at,last_seq,persisted_seq,error)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,0,0,?)`,
      [
        id,
        input.agent.id,
        input.agent.name,
        input.sessionId,
        input.task,
        "running",
        input.workspace,
        null,
        input.background ? 1 : 0,
        now,
        now,
        null,
      ],
    );
    const row = (await db.get<AcpRunRow>("SELECT * FROM acp_runs WHERE id = ?", [id]))!;
    const run = this.attach(new AcpRun(row));
    this.publishRun(run);
    return run;
  }

  private attach(run: AcpRun): AcpRun {
    run.setFlushHook(() => void this.flushRun(run).catch(() => {}));
    this.runs.set(run.id, run);
    return run;
  }

  async getOrLoad(id: string): Promise<AcpRun | null> {
    const existing = this.runs.get(id);
    if (existing) return existing;
    const inFlight = this.loads.get(id);
    if (inFlight) return inFlight;
    const load = this.loadRun(id).finally(() => this.loads.delete(id));
    this.loads.set(id, load);
    return load;
  }

  private async loadRun(id: string): Promise<AcpRun | null> {
    const row = await db.get<AcpRunRow>("SELECT * FROM acp_runs WHERE id = ?", [id]);
    if (!row) return null;
    // A concurrent call may have attached the run while this query was in flight; snapshot()
    // merges the persisted rows, so the live buffer must win.
    const concurrent = this.runs.get(id);
    if (concurrent) return concurrent;
    return this.attach(new AcpRun(row));
  }

  async call(input: {
    items: { agentId: string; prompt: string }[];
    waitForOutput: boolean;
    sessionId: string;
    workspace: string;
    toolCallId?: string;
    emit?: (event: AgentEvent) => void;
  }): Promise<AcpCallResult[]> {
    return Promise.all(
      input.items.map(async (item) => {
        const agent = await getAcpAgent(item.agentId);
        if (!agent) {
          throw new Error(
            `ACP agent “${item.agentId}” was not found. Use list_available_acp_agents to get the exact id.`,
          );
        }
        let connection: AcpConnection;
        try {
          connection = await this.connect(agent.id);
        } catch (err) {
          throw new Error(`Could not connect ${agent.name}: ${(err as Error).message}`, { cause: err });
        }
        const run = await this.createRun({
          agent,
          sessionId: input.sessionId,
          task: item.prompt,
          workspace: input.workspace,
          background: !input.waitForOutput,
        });
        if (input.toolCallId && input.emit) {
          input.emit({
            type: "acp_run",
            toolCallId: input.toolCallId,
            runId: run.id,
            agent: agent.name,
            logoUrl: agent.logoUrl,
            website: agent.website,
          });
        }
        if (!input.waitForOutput) {
          void this.launch(run, agent.id, item.prompt, connection);
          return {
            runId: run.id,
            agentId: agent.id,
            agent: agent.name,
            status: "started" as const,
            output: "",
            outputPath: acpOutputPath(agent.name, run.id),
          };
        }
        return this.launch(run, agent.id, item.prompt, connection);
      }),
    );
  }

  /** Cancel the running turn, then send the new instruction in the same ACP session. */
  async interrupt(input: {
    sessionId: string;
    agentId: string;
    prompt: string;
    workspace?: string;
  }): Promise<AcpCallResult> {
    const key = `${input.sessionId}\u0000${input.agentId}`;
    const active = this.active.get(key);
    if (active) {
      active.abort();
      await this.completions.get(active.id)?.catch(() => {});
    }
    const agent = await getAcpAgent(input.agentId);
    if (!agent) {
      throw new Error(`ACP agent “${input.agentId}” was not found. Use list_available_acp_agents to get the exact id.`);
    }
    const connection = await this.connect(agent.id);
    const run = await this.createRun({
      agent,
      sessionId: input.sessionId,
      task: input.prompt,
      workspace: active?.workspace ?? input.workspace ?? datadir.defaultWorkspace,
      background: false,
    });
    return this.launch(run, agent.id, input.prompt, connection);
  }

  private launch(
    run: AcpRun,
    agentId: string,
    prompt: string,
    connection: AcpConnection,
  ): Promise<AcpCallResult> {
    run.running = true;
    run.resetAbortController();
    const key = `${run.sessionId ?? ""}\u0000${agentId}`;
    const promise = this.lockFor(run.sessionId ?? "", agentId).run(async (): Promise<AcpCallResult> => {
      const result = await this.executeRun(run, agentId, prompt, connection, key);
      let outputPath: string | null = null;
      if (run.background) {
        outputPath = await writeAcpOutput({
          agent: run.agent,
          runId: run.id,
          prompt,
          output: result.output,
          error: result.isError ? run.error : null,
        }).catch(() => null);
        if (outputPath) run.outputPath = outputPath;
      }
      return {
        runId: run.id,
        agentId,
        agent: run.agent,
        status: result.isError ? "error" : "done",
        output: result.output,
        outputPath: outputPath ?? (run.background ? acpOutputPath(run.agent, run.id) : null),
      };
    });
    this.completions.set(run.id, promise);
    void promise.finally(() => this.completions.delete(run.id)).catch(() => {});
    return promise;
  }

  private async executeRun(
    run: AcpRun,
    agentId: string,
    prompt: string,
    connection: AcpConnection,
    key: string,
  ): Promise<ExecuteResult> {
    const state: RunState = {
      messageId: null,
      acpMessageId: null,
      output: "",
      toolNames: new Map(),
      toolText: new Map(),
    };
    this.active.set(key, run);
    try {
      if (run.controller.signal.aborted) {
        run.setStatus("aborted");
        return { output: "ACP agent run was aborted before it started.", isError: false };
      }
      const acpSessionId = await this.sessionFor(connection, run.sessionId ?? "", agentId, run.workspace);
      run.setStatus("running");
      const response = await connection.prompt(
        acpSessionId,
        prompt,
        (update) => this.applyUpdate(run, state, update),
        run.controller.signal,
      );
      this.closeMessage(run, state);
      if (response.stopReason === "cancelled" || run.controller.signal.aborted) {
        run.setStatus("aborted");
        return { output: state.output.trim(), isError: false };
      }
      run.setStatus("idle");
      return { output: state.output.trim(), isError: false };
    } catch (err) {
      this.closeMessage(run, state);
      const aborted = run.controller.signal.aborted || (err as { code?: number })?.code === -32800;
      if (aborted) {
        run.setStatus("aborted");
        return { output: state.output.trim(), isError: false };
      }
      const message = (err as Error)?.message ?? String(err);
      run.error = message;
      run.emit({ type: "error", message });
      run.setStatus("error");
      return { output: `ACP agent failed: ${message}`, isError: true };
    } finally {
      this.active.delete(key);
      run.running = false;
      run.flushDeltas();
      await this.flushRun(run, true).catch((err) => log.error(`flush failed for ${run.id}: ${(err as Error).message}`));
      this.publishRun(run);
    }
  }

  // ---- session/update mapping -------------------------------------------

  private ensureMessage(run: AcpRun, state: RunState): string {
    if (state.messageId) return state.messageId;
    state.messageId = newId("msg");
    run.emit({ type: "message_start", messageId: state.messageId, role: "assistant" });
    return state.messageId;
  }

  private closeMessage(run: AcpRun, state: RunState) {
    if (!state.messageId) return;
    run.flushDeltas();
    run.emit({ type: "message_end", messageId: state.messageId });
    state.messageId = null;
    state.acpMessageId = null;
  }

  private applyUpdate(run: AcpRun, state: RunState, update: SessionUpdate) {
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const text = contentText(update.content);
        if (!text) return;
        const acpMessageId = update.messageId ?? null;
        if (acpMessageId && state.acpMessageId && acpMessageId !== state.acpMessageId) {
          this.closeMessage(run, state);
        }
        if (acpMessageId) state.acpMessageId = acpMessageId;
        const messageId = this.ensureMessage(run, state);
        state.output += text;
        run.delta("text", messageId, text);
        return;
      }
      case "agent_thought_chunk": {
        const text = contentText(update.content);
        if (!text) return;
        const messageId = this.ensureMessage(run, state);
        run.delta("reasoning", messageId, text);
        return;
      }
      case "tool_call": {
        const messageId = this.ensureMessage(run, state);
        const name = update.name || update.title || "tool";
        state.toolNames.set(update.toolCallId, name);
        run.emit({
          type: "tool_call",
          messageId,
          toolCallId: update.toolCallId,
          name,
          args: JSON.stringify(update.rawInput ?? {}),
        });
        return;
      }
      case "tool_call_update": {
        const name = state.toolNames.get(update.toolCallId) ?? update.title ?? "tool";
        const status = update.status ?? null;
        const output = toolOutputText(update);
        if (status === "completed" || status === "failed") {
          state.toolText.delete(update.toolCallId);
          run.emit({
            type: "tool_result",
            toolCallId: update.toolCallId,
            name,
            output,
            isError: status === "failed",
            durationMs: 0,
          });
          return;
        }
        if (!output) return;
        const previous = state.toolText.get(update.toolCallId) ?? "";
        const delta = output.startsWith(previous) ? output.slice(previous.length) : output;
        state.toolText.set(update.toolCallId, output);
        if (delta) run.toolProgress(update.toolCallId, "stdout", delta);
        return;
      }
      case "notice": {
        const text = [update.title, update.description].filter(Boolean).join(" — ");
        if (!text) return;
        const messageId = this.ensureMessage(run, state);
        run.delta("text", messageId, `> ${text}\n\n`);
        return;
      }
      default:
        // plan / plan_update / usage_update / session_info_update / available_commands_update
        return;
    }
  }

  // ---- persistence ------------------------------------------------------

  async snapshot(id: string) {
    const run = await this.getOrLoad(id);
    if (!run) return null;
    const persisted = await db.all<{ seq: number; type: string; data: string; ts: number }>(
      "SELECT seq, type, data, ts FROM acp_events WHERE run_id = ? ORDER BY seq ASC LIMIT ?",
      [id, EVENT_LIMIT],
    );
    const messages: MessageView[] = materialize(withPendingTail(persisted, run.pending));
    return { session: run.snapshot(), messages, lastSeq: run.seq, persistedSeq: run.persistedSeq };
  }

  async listBySession(sessionId: string): Promise<AcpRunSummary[]> {
    const rows = await db.all<AcpRunRow>(
      `SELECT id, agent_id, agent_name, session_id, task, status, background, output_path, error, created_at, updated_at
       FROM acp_runs WHERE session_id = ? ORDER BY created_at DESC LIMIT 200`,
      [sessionId],
    );
    return rows.map((row) => {
      const live = this.runs.get(row.id);
      return {
        id: row.id,
        agentId: row.agent_id,
        agent: live?.agent ?? row.agent_name,
        sessionId: row.session_id,
        task: live?.task ?? row.task,
        status: live?.status ?? row.status,
        background: (live?.background ?? row.background === 1) as boolean,
        outputPath: live?.outputPath ?? row.output_path,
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

  async flushRun(run: AcpRun, force = false) {
    run.flushDeltas();
    const statusChanged = this.lastPersistedStatus.get(run.id) !== run.status;
    if (!run.pending.length && !statusChanged && !force) return;
    // Keep rows in RAM until the write commits so a concurrent snapshot still sees them.
    const pendingRows = run.pending.slice();
    const rows = mergeRows(pendingRows);
    const flushed = new Set(pendingRows);
    const lastSeq = pendingRows.length ? pendingRows[pendingRows.length - 1].seq : run.persistedSeq;
    try {
      await db.flushAcp(run.id, rows, lastSeq, {
        status: run.status,
        outputPath: run.outputPath,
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
    this.flushTimer = null;
    await this.flushAll();
    await Promise.all([...this.connections.values()].map((connection) => connection.close().catch(() => {})));
    this.connections.clear();
  }

  private async abortRunsOfAgent(agentId: string) {
    for (const [key, run] of this.active) {
      if (run.agentId !== agentId) continue;
      run.abort();
      await this.completions.get(run.id)?.catch(() => {});
      this.active.delete(key);
    }
  }

  private publishRun(run: AcpRun) {
    publish({
      type: "acp_run",
      sessionId: run.sessionId ?? undefined,
      runId: run.id,
      agentId: run.agentId,
      agent: run.agent,
      status: run.status,
    });
  }
}

export const acpAgentManager = new AcpAgentManager();
