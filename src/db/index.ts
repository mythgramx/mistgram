import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { openSqlite, type SqliteDb } from "./sqlite.ts";
import { SCHEMA_SQL } from "./schema.ts";
import { datadir } from "../datadir/index.ts";
import { createLogger } from "../util/logger.ts";
import type { EventRow, TokenUsage } from "../worker/writer.ts";

const log = createLogger("db");

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
let reader: SqliteDb | null = null;
let readyResolve: (v: { version: string; driver: string }) => void;
const ready = new Promise<{ version: string; driver: string }>((r) => (readyResolve = r));

/**
 * Worker threads reject most Node CLI flags. Keep only the TypeScript loader so
 * `tsx --test` (which passes many V8 flags) can still start the writer.
 */
function workerExecArgv(): string[] {
  const args: string[] = [];
  for (let i = 0; i < process.execArgv.length; i++) {
    const arg = process.execArgv[i];
    if (arg === "--import") {
      args.push("--import", process.execArgv[i + 1] ?? "tsx");
      i++;
    } else if (arg.startsWith("--import=")) {
      args.push(arg);
    }
  }
  return args.length ? args : ["--import", tsxLoader()];
}

/**
 * A bare `tsx` specifier resolves against the process cwd, which is the user's project when the
 * agent runs from an installed package. Resolve it from this module instead.
 */
function tsxLoader(): string {
  try {
    return import.meta.resolve("tsx");
  } catch {
    return "tsx";
  }
}

function call<T = void>(payload: Record<string, unknown>, transfer?: any[]): Promise<T> {
  if (!worker) return Promise.reject(new Error("writer not started"));
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker!.postMessage({ id, ...payload }, transfer);
  });
}

/** Additive migrations for databases created before a column existed. */
async function migrate(conn: SqliteDb): Promise<void> {
  const columns = await conn.all<{ name: string }>("PRAGMA table_info(providers)");
  const names = new Set(columns.map((c) => c.name));
  if (!names.has("reasoning_enabled")) {
    await conn.exec("ALTER TABLE providers ADD COLUMN reasoning_enabled INTEGER NOT NULL DEFAULT 0");
  }
  if (!names.has("reasoning_effort")) {
    await conn.exec("ALTER TABLE providers ADD COLUMN reasoning_effort TEXT");
  }

  const sessionColumns = await conn.all<{ name: string }>("PRAGMA table_info(sessions)");
  if (!sessionColumns.some((column) => column.name === "archived")) {
    await conn.exec("ALTER TABLE sessions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0");
  }
  if (!sessionColumns.some((column) => column.name === "custom_agent")) {
    await conn.exec("ALTER TABLE sessions ADD COLUMN custom_agent TEXT");
  }
  if (!sessionColumns.some((column) => column.name === "context_tokens")) {
    await conn.exec("ALTER TABLE sessions ADD COLUMN context_tokens INTEGER NOT NULL DEFAULT 0");
  }
  if (!sessionColumns.some((column) => column.name === "team_id")) {
    await conn.exec("ALTER TABLE sessions ADD COLUMN team_id TEXT");
  }
  if (!sessionColumns.some((column) => column.name === "ceo_id")) {
    await conn.exec("ALTER TABLE sessions ADD COLUMN ceo_id TEXT");
  }
  if (!sessionColumns.some((column) => column.name === "schedule_id")) {
    await conn.exec("ALTER TABLE sessions ADD COLUMN schedule_id TEXT");
  }
  if (!sessionColumns.some((column) => column.name === "channel_id")) {
    await conn.exec("ALTER TABLE sessions ADD COLUMN channel_id TEXT");
  }

  // The global max-tokens setting was replaced by each model's output limit.
  await conn.exec("DELETE FROM settings WHERE key = 'max_tokens'");
}

export const db = {
  get ready() {
    return ready;
  },

  async init(): Promise<{ version: string; driver: string }> {
    reader = await openSqlite(datadir.databaseFile);
    await reader.exec(SCHEMA_SQL);
    await migrate(reader);

    const workerUrl = new URL("../worker/writer.ts", import.meta.url);
    worker = new Worker(workerUrl, {
      env: { ...process.env, MISTGRAM_DB_FILE: datadir.databaseFile },
      execArgv: workerExecArgv(),
      stdout: true,
      stderr: true,
    });
    worker.stdout?.on("data", (d) => log.debug(String(d).trim()));
    worker.stderr?.on("data", (d) => log.error(String(d).trim()));
    worker.on("message", (msg: any) => {
      if (msg.type === "ready") {
        log.info(`sqlite ready: ${msg.driver} ${msg.version}`);
        readyResolve({ version: msg.version, driver: msg.driver });
        return;
      }
      if (msg.type === "fatal") {
        log.error(`writer fatal: ${msg.error}`);
        for (const w of waiting.values()) w.reject(new Error(msg.error));
        waiting.clear();
        return;
      }
      const w = waiting.get(msg.id);
      if (!w) return;
      waiting.delete(msg.id);
      if (msg.ok) w.resolve(undefined);
      else w.reject(new Error(msg.error));
    });
    worker.on("error", (err: Error) => log.error(`writer error: ${err.message}`));
    await ready;
    return ready;
  },

  /** Persist a batch of already-coalesced events for one session in a single transaction. */
  async flush(sessionId: string, rows: EventRow[], lastSeq: number, extra?: { status?: string; title?: string; tokens?: TokenUsage }) {
    if (!rows.length && !extra) return;
    await call({ type: "flush", sessionId, rows, lastSeq, ...extra });
  },

  /** Persist a batch of coalesced sub-agent run events in one transaction. */
  async flushSubAgent(
    runId: string,
    rows: EventRow[],
    lastSeq: number,
    extra?: { status?: string; tokens?: TokenUsage; outputPath?: string | null; error?: string | null },
  ) {
    if (!rows.length && !extra) return;
    await call({ type: "flushSubAgent", runId, rows, lastSeq, ...extra });
  },

  /** Persist a batch of coalesced context-agent run events in one transaction. */
  async flushContext(
    runId: string,
    rows: EventRow[],
    lastSeq: number,
    extra?: {
      status?: string;
      tokens?: TokenUsage;
      inputTokens?: number;
      summaryTokens?: number;
      messagesAfter?: number;
      error?: string | null;
    },
  ) {
    if (!rows.length && !extra) return;
    await call({ type: "flushContext", runId, rows, lastSeq, ...extra });
  },

  /** Persist a batch of coalesced multi-agent team events in one transaction. */
  async flushTeamAgent(
    chatAgentId: string,
    rows: EventRow[],
    lastSeq: number,
    extra?: {
      status?: string;
      tokens?: TokenUsage;
      context?: number;
      error?: string | null;
      pendingReportTo?: string | null;
      pendingTask?: string | null;
    },
  ) {
    if (!rows.length && !extra) return;
    await call({ type: "flushTeamAgent", chatAgentId, rows, lastSeq, ...extra });
  },

  /** Persist a batch of coalesced memory-agent run events in one transaction. */
  async flushMemory(
    runId: string,
    rows: EventRow[],
    lastSeq: number,
    extra?: { status?: string; tokens?: TokenUsage; report?: string | null; error?: string | null },
  ) {
    if (!rows.length && !extra) return;
    await call({ type: "flushMemory", runId, rows, lastSeq, ...extra });
  },

  /** Persist a batch of coalesced external ACP agent run events in one transaction. */
  async flushAcp(
    runId: string,
    rows: EventRow[],
    lastSeq: number,
    extra?: { status?: string; outputPath?: string | null; error?: string | null },
  ) {
    if (!rows.length && !extra) return;
    await call({ type: "flushAcp", runId, rows, lastSeq, ...extra });
  },

  async exec(sql: string, params?: unknown[]) {
    await call({ type: "exec", sql, params });
  },

  async execMany(statements: { sql: string; params?: unknown[] }[]) {
    await call({ type: "execMany", statements });
  },

  async all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    if (!reader) throw new Error("reader not ready");
    return reader.all<T>(sql, params);
  },

  async get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined> {
    if (!reader) throw new Error("reader not ready");
    return reader.get<T>(sql, params);
  },

  async close() {
    if (worker) {
      try {
        await call({ type: "close" });
      } catch {}
      await worker.terminate().catch(() => {});
      worker = null;
    }
    if (reader) await reader.close();
    reader = null;
  },
};

export const dbFile = datadir.databaseFile;
export type { EventRow, TokenUsage };
