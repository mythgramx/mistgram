import { formatInZone } from "../schedules/cron.ts";
import type { ScheduleRun, ScheduleView } from "../schedules/types.ts";

/** Prompt limit enforced by the automations store. */
export const SCHEDULE_PROMPT_MAX = 50_000;

/** Tool cadence names mapped onto the trigger kinds the scheduler understands. */
export const TRIGGER_KIND = {
  one_time: "once",
  every_x: "interval",
  daily: "daily",
  weekly: "weekly",
  monthly: "monthly",
  custom_cron: "cron",
} as const;

export const WEEKDAY_INDEX: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

/**
 * The schedule manager owns runs and imports the session manager, which imports the tool
 * registry. Loading it on demand keeps that cycle out of module evaluation, so importing a
 * schedule tool directly (tests, ACP) never sees a half-initialized registry.
 */
export async function loadScheduleManager() {
  const { scheduleManager } = await import("../schedules/manager.ts");
  return scheduleManager;
}

/** `9:5` / `09:05` → `09:05`; null when the value is not a clock time. */
export function normalizeClock(value: string | undefined): string | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec((value ?? "").trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${match[2]}`;
}

/** `2026-1-5` / `2026-01-05` → `2026-01-05`; null when the value is not a date. */
export function normalizeDate(value: string | undefined): string | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec((value ?? "").trim());
  if (!match) return null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${match[1]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Wall-clock bounds are stored as `YYYY-MM-DDTHH:mm` in the schedule timezone. */
export function startBound(date: string | null): string | null {
  return date ? `${date}T00:00` : null;
}

export function endBound(date: string | null): string | null {
  return date ? `${date}T23:59` : null;
}

export function formatWhen(ts: number | null | undefined, timezone: string): string {
  if (!ts) return "not scheduled";
  return `${formatInZone(new Date(ts), timezone)} (${timezone})`;
}

export function statusWord(enabled: boolean): "active" | "paused" {
  return enabled ? "active" : "paused";
}

function runLine(run: ScheduleRun, timezone: string): string {
  const duration = run.durationMs == null ? "" : ` · ${Math.max(1, Math.round(run.durationMs / 1000))}s`;
  const session = run.sessionId ? ` · session ${run.sessionId}` : "";
  return `${formatWhen(run.startedAt, timezone)} · ${run.status}${duration}${session}`;
}

export function lastRunLine(view: ScheduleView): string {
  return view.lastRun ? runLine(view.lastRun, view.trigger.timezone) : "never";
}

/** One schedule as the list tool prints it. */
export function scheduleLine(view: ScheduleView): string {
  const label = view.method === "webhook" ? `${statusWord(view.enabled)}, webhook` : statusWord(view.enabled);
  const lines = [
    `- ${view.id} — ${view.name} [${label}]`,
    `  ${view.summary}`,
    `  next: ${formatWhen(view.nextRunAt, view.trigger.timezone)} · last: ${lastRunLine(view)}`,
  ];
  if (view.activeRun) {
    lines.push(`  running now · run ${view.activeRun.id} · session ${view.activeRun.sessionId ?? "—"}`);
  }
  return lines.join("\n");
}

export function recentRunLines(runs: ScheduleRun[], timezone: string, limit = 5): string[] {
  return runs.slice(0, limit).map((run) => `- ${runLine(run, timezone)}`);
}
