import { parentPort } from "node:worker_threads";
import { openSqlite, type SqliteDb } from "../db/sqlite.ts";
import { SCHEMA_SQL } from "../db/schema.ts";

/**
 * Dedicated SQLite writer thread.
 *
 * All writes land here so the HTTP/LLM event loop never blocks on disk. The flush message
 * carries every event accumulated since the previous flush (already coalesced into chunks by
 * the session layer), and is applied in one IMMEDIATE transaction.
 */
type Inbound =
  | { id: number; type: "flush"; sessionId: string; rows: EventRow[]; lastSeq: number; status?: string; title?: string; tokens?: TokenUsage }
  | {
      id: number;
      type: "flushSubAgent";
      runId: string;
      rows: EventRow[];
      lastSeq: number;
      status?: string;
      tokens?: TokenUsage;
      outputPath?: string | null;
      error?: string | null;
    }
  | {
      id: number;
      type: "flushContext";
      runId: string;
      rows: EventRow[];
      lastSeq: number;
      status?: string;
      tokens?: TokenUsage;
      inputTokens?: number;
      summaryTokens?: number;
      messagesAfter?: number;
      error?: string | null;
    }
  | {
      id: number;
      type: "flushTeamAgent";
      chatAgentId: string;
      rows: EventRow[];
      lastSeq: number;
      status?: string;
      tokens?: TokenUsage;
      context?: number;
      error?: string | null;
      pendingReportTo?: string | null;
      pendingTask?: string | null;
    }
  | {
      id: number;
      type: "flushMemory";
      runId: string;
      rows: EventRow[];
      lastSeq: number;
      status?: string;
      tokens?: TokenUsage;
      report?: string | null;
      error?: string | null;
    }
  | {
      id: number;
      type: "flushAcp";
      runId: string;
      rows: EventRow[];
      lastSeq: number;
      status?: string;
      outputPath?: string | null;
      error?: string | null;
    }
  | { id: number; type: "exec"; sql: string; params?: unknown[] }
  | { id: number; type: "execMany"; statements: { sql: string; params?: unknown[] }[] }
  | { id: number; type: "close" };

export interface EventRow {
  seq: number;
  type: string;
  data: string;
  ts: number;
}

export interface TokenUsage {
  prompt: number;
  completion: number;
  total: number;
  /** Estimated tokens in the current model context (sessions only). */
  context?: number;
}

let db: SqliteDb;
let flushing = false;
const queue: (() => Promise<void>)[] = [];

function reply(id: number, payload: Record<string, unknown>) {
  parentPort?.postMessage({ id, ...payload });
}

async function handle(msg: Inbound) {
  if (msg.type === "flush") {
    await db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of msg.rows) {
        await db.run(
          "INSERT OR REPLACE INTO events(session_id, seq, type, data, ts) VALUES (?,?,?,?,?)",
          [msg.sessionId, row.seq, row.type, row.data, row.ts],
        );
      }
      await db.run(
        `UPDATE sessions SET
           last_seq = MAX(last_seq, ?),
           persisted_seq = MAX(persisted_seq, ?),
           updated_at = ?,
           status = COALESCE(?, status),
           title = COALESCE(?, title),
           prompt_tokens = ?,
           completion_tokens = ?,
           total_tokens = ?,
           context_tokens = ?
         WHERE id = ?`,
        [
          msg.lastSeq,
          msg.lastSeq,
          Date.now(),
          msg.status ?? null,
          msg.title ?? null,
          msg.tokens?.prompt ?? 0,
          msg.tokens?.completion ?? 0,
          msg.tokens?.total ?? 0,
          msg.tokens?.context ?? 0,
          msg.sessionId,
        ],
      );
      await db.exec("COMMIT");
    } catch (err) {
      try {
        await db.exec("ROLLBACK");
      } catch {}
      throw err;
    }
    return;
  }
  if (msg.type === "flushSubAgent") {
    await db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of msg.rows) {
        await db.run(
          "INSERT OR REPLACE INTO sub_agent_events(run_id, seq, type, data, ts) VALUES (?,?,?,?,?)",
          [msg.runId, row.seq, row.type, row.data, row.ts],
        );
      }
      await db.run(
        `UPDATE sub_agent_runs SET
           last_seq = MAX(last_seq, ?),
           persisted_seq = MAX(persisted_seq, ?),
           updated_at = ?,
           status = COALESCE(?, status),
           output_path = COALESCE(?, output_path),
           error = ?,
           prompt_tokens = ?,
           completion_tokens = ?,
           total_tokens = ?
         WHERE id = ?`,
        [
          msg.lastSeq,
          msg.lastSeq,
          Date.now(),
          msg.status ?? null,
          msg.outputPath ?? null,
          msg.error ?? null,
          msg.tokens?.prompt ?? 0,
          msg.tokens?.completion ?? 0,
          msg.tokens?.total ?? 0,
          msg.runId,
        ],
      );
      await db.exec("COMMIT");
    } catch (err) {
      try {
        await db.exec("ROLLBACK");
      } catch {}
      throw err;
    }
    return;
  }
  if (msg.type === "flushContext") {
    await db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of msg.rows) {
        await db.run(
          "INSERT OR REPLACE INTO context_events(run_id, seq, type, data, ts) VALUES (?,?,?,?,?)",
          [msg.runId, row.seq, row.type, row.data, row.ts],
        );
      }
      await db.run(
        `UPDATE context_runs SET
           last_seq = MAX(last_seq, ?),
           persisted_seq = MAX(persisted_seq, ?),
           updated_at = ?,
           status = COALESCE(?, status),
           input_tokens = COALESCE(?, input_tokens),
           summary_tokens = COALESCE(?, summary_tokens),
           messages_after = COALESCE(?, messages_after),
           error = ?,
           prompt_tokens = ?,
           completion_tokens = ?,
           total_tokens = ?
         WHERE id = ?`,
        [
          msg.lastSeq,
          msg.lastSeq,
          Date.now(),
          msg.status ?? null,
          msg.inputTokens ?? null,
          msg.summaryTokens ?? null,
          msg.messagesAfter ?? null,
          msg.error ?? null,
          msg.tokens?.prompt ?? 0,
          msg.tokens?.completion ?? 0,
          msg.tokens?.total ?? 0,
          msg.runId,
        ],
      );
      await db.exec("COMMIT");
    } catch (err) {
      try {
        await db.exec("ROLLBACK");
      } catch {}
      throw err;
    }
    return;
  }
  if (msg.type === "flushTeamAgent") {
    await db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of msg.rows) {
        await db.run(
          "INSERT OR REPLACE INTO team_agent_events(chat_agent_id, seq, type, data, ts) VALUES (?,?,?,?,?)",
          [msg.chatAgentId, row.seq, row.type, row.data, row.ts],
        );
      }
      await db.run(
        `UPDATE team_agent_chats SET
           last_seq = MAX(last_seq, ?),
           persisted_seq = MAX(persisted_seq, ?),
           updated_at = ?,
           status = COALESCE(?, status),
           error = ?,
           context_tokens = COALESCE(?, context_tokens),
           pending_report_to = CASE WHEN ? = 1 THEN ? ELSE pending_report_to END,
           pending_task = CASE WHEN ? = 1 THEN ? ELSE pending_task END,
           prompt_tokens = ?,
           completion_tokens = ?,
           total_tokens = ?
         WHERE id = ?`,
        [
          msg.lastSeq,
          msg.lastSeq,
          Date.now(),
          msg.status ?? null,
          msg.error ?? null,
          msg.context ?? null,
          msg.pendingReportTo === undefined ? 0 : 1,
          msg.pendingReportTo ?? null,
          msg.pendingTask === undefined ? 0 : 1,
          msg.pendingTask ?? null,
          msg.tokens?.prompt ?? 0,
          msg.tokens?.completion ?? 0,
          msg.tokens?.total ?? 0,
          msg.chatAgentId,
        ],
      );
      await db.exec("COMMIT");
    } catch (err) {
      try {
        await db.exec("ROLLBACK");
      } catch {}
      throw err;
    }
    return;
  }
  if (msg.type === "flushMemory") {
    await db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of msg.rows) {
        await db.run(
          "INSERT OR REPLACE INTO memory_events(run_id, seq, type, data, ts) VALUES (?,?,?,?,?)",
          [msg.runId, row.seq, row.type, row.data, row.ts],
        );
      }
      await db.run(
        `UPDATE memory_runs SET
           last_seq = MAX(last_seq, ?),
           persisted_seq = MAX(persisted_seq, ?),
           updated_at = ?,
           status = COALESCE(?, status),
           report = COALESCE(?, report),
           error = ?,
           prompt_tokens = ?,
           completion_tokens = ?,
           total_tokens = ?
         WHERE id = ?`,
        [
          msg.lastSeq,
          msg.lastSeq,
          Date.now(),
          msg.status ?? null,
          msg.report ?? null,
          msg.error ?? null,
          msg.tokens?.prompt ?? 0,
          msg.tokens?.completion ?? 0,
          msg.tokens?.total ?? 0,
          msg.runId,
        ],
      );
      await db.exec("COMMIT");
    } catch (err) {
      try {
        await db.exec("ROLLBACK");
      } catch {}
      throw err;
    }
    return;
  }
  if (msg.type === "flushAcp") {
    await db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of msg.rows) {
        await db.run(
          "INSERT OR REPLACE INTO acp_events(run_id, seq, type, data, ts) VALUES (?,?,?,?,?)",
          [msg.runId, row.seq, row.type, row.data, row.ts],
        );
      }
      await db.run(
        `UPDATE acp_runs SET
           last_seq = MAX(last_seq, ?),
           persisted_seq = MAX(persisted_seq, ?),
           updated_at = ?,
           status = COALESCE(?, status),
           output_path = COALESCE(?, output_path),
           error = ?
         WHERE id = ?`,
        [msg.lastSeq, msg.lastSeq, Date.now(), msg.status ?? null, msg.outputPath ?? null, msg.error ?? null, msg.runId],
      );
      await db.exec("COMMIT");
    } catch (err) {
      try {
        await db.exec("ROLLBACK");
      } catch {}
      throw err;
    }
    return;
  }
  if (msg.type === "exec") {
    const upper = msg.sql.trim().slice(0, 6).toUpperCase();
    if (upper === "INSERT" || upper === "UPDATE" || upper === "DELETE" || upper === "CREATE" || upper === "PRAGMA" || upper === "ALTER") {
      await db.run(msg.sql, msg.params);
    } else {
      await db.exec(msg.sql);
    }
    return;
  }
  if (msg.type === "execMany") {
    await db.exec("BEGIN IMMEDIATE");
    try {
      for (const st of msg.statements) await db.run(st.sql, st.params);
      await db.exec("COMMIT");
    } catch (err) {
      try {
        await db.exec("ROLLBACK");
      } catch {}
      throw err;
    }
    return;
  }
  if (msg.type === "close") {
    await db.close();
    setImmediate(() => process.exit(0));
  }
}

parentPort?.on("message", (msg: Inbound) => {
  queue.push(async () => {
    try {
      await handle(msg);
      reply(msg.id, { ok: true });
    } catch (err) {
      reply(msg.id, { ok: false, error: (err as Error).message });
    }
  });
  if (!flushing) drain();
});

async function drain() {
  flushing = true;
  while (queue.length) {
    const job = queue.shift()!;
    await job();
  }
  flushing = false;
}

async function boot() {
  const file = process.env.MISTGRAM_DB_FILE ?? process.env.MYTHGRAM_DB_FILE!;
  db = await openSqlite(file);
  await db.exec(SCHEMA_SQL);
  parentPort?.postMessage({ type: "ready", version: db.version, driver: db.driver });
}

boot().catch((err) => {
  parentPort?.postMessage({ type: "fatal", error: (err as Error).message });
  process.exit(1);
});
