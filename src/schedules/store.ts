/** SQLite persistence for automations and their run history. */

import { db } from "../db/index.ts";
import type {
  NormalTrigger,
  RunStatus,
  RunTrigger,
  ScheduleRecord,
  ScheduleRun,
  WebhookConfig,
} from "./types.ts";

interface ScheduleRow {
  id: string;
  name: string;
  description: string;
  prompt: string;
  method: string;
  enabled: number;
  agent: string | null;
  workspace: string;
  trigger_json: string;
  webhook_json: string | null;
  max_runtime_minutes: number;
  next_run_at: number | null;
  last_run_at: number | null;
  last_status: string | null;
  last_error: string | null;
  run_count: number;
  created_at: number;
  updated_at: number;
}

interface RunRow {
  id: string;
  schedule_id: string;
  session_id: string | null;
  trigger: string;
  status: string;
  prompt: string;
  payload: string | null;
  error: string | null;
  idempotency_key: string | null;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
}

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function scheduleFromRow(row: ScheduleRow): ScheduleRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? "",
    prompt: row.prompt,
    method: row.method === "webhook" ? "webhook" : "normal",
    enabled: row.enabled === 1,
    agent: row.agent,
    workspace: row.workspace,
    trigger: parseJson<NormalTrigger>(row.trigger_json, {
      kind: "daily",
      timezone: "UTC",
      at: null,
      every: null,
      unit: null,
      time: "09:00",
      weekdays: null,
      dayOfMonth: null,
      expression: null,
      startAt: null,
      endAt: null,
    }),
    webhook: parseJson<WebhookConfig | null>(row.webhook_json, null),
    maxRuntimeMinutes: row.max_runtime_minutes ?? 60,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    lastStatus: (row.last_status as RunStatus | null) ?? null,
    lastError: row.last_error,
    runCount: row.run_count ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function runFromRow(row: RunRow): ScheduleRun {
  return {
    id: row.id,
    scheduleId: row.schedule_id,
    sessionId: row.session_id,
    trigger: (row.trigger as RunTrigger) ?? "schedule",
    status: (row.status as RunStatus) ?? "running",
    prompt: row.prompt ?? "",
    payload: row.payload,
    error: row.error,
    idempotencyKey: row.idempotency_key,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
  };
}

export interface SchedulePatch {
  name?: string;
  description?: string;
  prompt?: string;
  method?: string;
  enabled?: boolean;
  agent?: string | null;
  workspace?: string;
  trigger?: NormalTrigger;
  webhook?: WebhookConfig | null;
  maxRuntimeMinutes?: number;
  nextRunAt?: number | null;
  lastRunAt?: number | null;
  lastStatus?: RunStatus | null;
  lastError?: string | null;
  runCount?: number;
}

const COLUMNS: Record<keyof SchedulePatch, string> = {
  name: "name",
  description: "description",
  prompt: "prompt",
  method: "method",
  enabled: "enabled",
  agent: "agent",
  workspace: "workspace",
  trigger: "trigger_json",
  webhook: "webhook_json",
  maxRuntimeMinutes: "max_runtime_minutes",
  nextRunAt: "next_run_at",
  lastRunAt: "last_run_at",
  lastStatus: "last_status",
  lastError: "last_error",
  runCount: "run_count",
};

function encode(key: keyof SchedulePatch, value: unknown): unknown {
  if (key === "enabled") return value ? 1 : 0;
  if (key === "trigger") return JSON.stringify(value ?? null);
  if (key === "webhook") return value ? JSON.stringify(value) : null;
  return value ?? null;
}

export const scheduleStore = {
  async list(): Promise<ScheduleRecord[]> {
    const rows = await db.all<ScheduleRow>("SELECT * FROM schedules ORDER BY created_at DESC");
    return rows.map(scheduleFromRow);
  },

  async get(id: string): Promise<ScheduleRecord | null> {
    const row = await db.get<ScheduleRow>("SELECT * FROM schedules WHERE id = ?", [id]);
    return row ? scheduleFromRow(row) : null;
  },

  async create(record: ScheduleRecord): Promise<void> {
    await db.exec(
      `INSERT INTO schedules(
         id, name, description, prompt, method, enabled, agent, workspace, trigger_json, webhook_json,
         max_runtime_minutes, next_run_at, last_run_at, last_status, last_error, run_count, created_at, updated_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        record.id,
        record.name,
        record.description,
        record.prompt,
        record.method,
        record.enabled ? 1 : 0,
        record.agent,
        record.workspace,
        JSON.stringify(record.trigger),
        record.webhook ? JSON.stringify(record.webhook) : null,
        record.maxRuntimeMinutes,
        record.nextRunAt,
        record.lastRunAt,
        record.lastStatus,
        record.lastError,
        record.runCount,
        record.createdAt,
        record.updatedAt,
      ],
    );
  },

  async update(id: string, patch: SchedulePatch): Promise<void> {
    const entries = Object.entries(patch).filter(([, value]) => value !== undefined) as [
      keyof SchedulePatch,
      unknown,
    ][];
    if (!entries.length) return;
    const fields: string[] = [];
    const params: unknown[] = [];
    for (const [key, value] of entries) {
      fields.push(`${COLUMNS[key]} = ?`);
      params.push(encode(key, value));
    }
    fields.push("updated_at = ?");
    params.push(Date.now(), id);
    await db.exec(`UPDATE schedules SET ${fields.join(", ")} WHERE id = ?`, params);
  },

  async remove(id: string): Promise<void> {
    await db.execMany([
      { sql: "DELETE FROM schedule_runs WHERE schedule_id = ?", params: [id] },
      { sql: "DELETE FROM schedules WHERE id = ?", params: [id] },
    ]);
  },

  /** Enabled normal schedules whose next run is due. */
  async listDue(now: number, limit = 25): Promise<ScheduleRecord[]> {
    const rows = await db.all<ScheduleRow>(
      `SELECT * FROM schedules
       WHERE enabled = 1 AND method = 'normal' AND next_run_at IS NOT NULL AND next_run_at <= ?
       ORDER BY next_run_at ASC LIMIT ?`,
      [now, limit],
    );
    return rows.map(scheduleFromRow);
  },

  async createRun(run: ScheduleRun): Promise<void> {
    await db.exec(
      `INSERT INTO schedule_runs(
         id, schedule_id, session_id, trigger, status, prompt, payload, error, idempotency_key,
         started_at, finished_at, duration_ms
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        run.id,
        run.scheduleId,
        run.sessionId,
        run.trigger,
        run.status,
        run.prompt,
        run.payload,
        run.error,
        run.idempotencyKey,
        run.startedAt,
        run.finishedAt,
        run.durationMs,
      ],
    );
  },

  async finishRun(
    id: string,
    result: { status: RunStatus; error: string | null; finishedAt: number; durationMs: number },
  ): Promise<void> {
    await db.exec(
      "UPDATE schedule_runs SET status = ?, error = ?, finished_at = ?, duration_ms = ? WHERE id = ?",
      [result.status, result.error, result.finishedAt, result.durationMs, id],
    );
  },

  async listRuns(scheduleId: string, limit = 50): Promise<ScheduleRun[]> {
    const rows = await db.all<RunRow>(
      "SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC LIMIT ?",
      [scheduleId, Math.min(Math.max(limit, 1), 200)],
    );
    return rows.map(runFromRow);
  },

  async lastRun(scheduleId: string): Promise<ScheduleRun | null> {
    const row = await db.get<RunRow>(
      "SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC LIMIT 1",
      [scheduleId],
    );
    return row ? runFromRow(row) : null;
  },

  /** Newest run per schedule, for the list view. */
  async latestRuns(): Promise<Map<string, ScheduleRun>> {
    const rows = await db.all<RunRow>("SELECT * FROM schedule_runs ORDER BY started_at DESC LIMIT 1000");
    const map = new Map<string, ScheduleRun>();
    for (const row of rows) {
      if (!map.has(row.schedule_id)) map.set(row.schedule_id, runFromRow(row));
    }
    return map;
  },

  async runningRuns(): Promise<ScheduleRun[]> {
    const rows = await db.all<RunRow>(
      "SELECT * FROM schedule_runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 200",
    );
    return rows.map(runFromRow);
  },

  async markRunningInterrupted(): Promise<number> {
    const rows = await db.all<{ id: string }>("SELECT id FROM schedule_runs WHERE status = 'running'");
    if (rows.length) {
      await db.exec("UPDATE schedule_runs SET status = 'interrupted', finished_at = ? WHERE status = 'running'", [
        Date.now(),
      ]);
    }
    return rows.length;
  },

  async countRunsSince(scheduleId: string, since: number, trigger?: RunTrigger): Promise<number> {
    const row = trigger
      ? await db.get<{ n: number }>(
          "SELECT COUNT(*) AS n FROM schedule_runs WHERE schedule_id = ? AND started_at >= ? AND trigger = ?",
          [scheduleId, since, trigger],
        )
      : await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM schedule_runs WHERE schedule_id = ? AND started_at >= ?", [
          scheduleId,
          since,
        ]);
    return Number(row?.n ?? 0);
  },

  async findIdempotent(scheduleId: string, key: string, since: number): Promise<ScheduleRun | null> {
    const row = await db.get<RunRow>(
      `SELECT * FROM schedule_runs
       WHERE schedule_id = ? AND idempotency_key = ? AND started_at >= ?
       ORDER BY started_at DESC LIMIT 1`,
      [scheduleId, key, since],
    );
    return row ? runFromRow(row) : null;
  },
};
