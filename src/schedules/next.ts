/** Next-run computation for every normal trigger kind. */

import {
  localInputToDate,
  nextCronDate,
  parseCron,
  zonedParts,
  zonedTimeToDate,
} from "./cron.ts";
import type { NormalTrigger } from "./types.ts";

const UNIT_MS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 } as const;
const MAX_SEARCH_DAYS = 366 * 5;

function timeParts(value: string | null): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value ?? "09:00");
  if (!match) return { hour: 9, minute: 0 };
  return { hour: Number(match[1]) % 24, minute: Number(match[2]) % 60 };
}

function startOf(trigger: NormalTrigger): Date | null {
  return trigger.startAt ? localInputToDate(trigger.startAt, trigger.timezone) : null;
}

function endOf(trigger: NormalTrigger): Date | null {
  return trigger.endAt ? localInputToDate(trigger.endAt, trigger.timezone) : null;
}

function withinBounds(candidate: Date, end: Date | null): Date | null {
  if (end && candidate.getTime() > end.getTime()) return null;
  return candidate;
}

function nextDaily(trigger: NormalTrigger, after: Date, start: Date | null, end: Date | null): Date | null {
  const { hour, minute } = timeParts(trigger.time);
  const local = zonedParts(after, trigger.timezone);
  for (let offset = 0; offset <= MAX_SEARCH_DAYS; offset += 1) {
    const day = new Date(Date.UTC(local.year, local.month - 1, local.day + offset));
    const candidate = zonedTimeToDate(
      {
        year: day.getUTCFullYear(),
        month: day.getUTCMonth() + 1,
        day: day.getUTCDate(),
        hour,
        minute,
      },
      trigger.timezone,
    );
    if (candidate.getTime() <= after.getTime()) continue;
    if (start && candidate.getTime() < start.getTime()) continue;
    return withinBounds(candidate, end);
  }
  return null;
}

function nextWeekly(trigger: NormalTrigger, after: Date, start: Date | null, end: Date | null): Date | null {
  const { hour, minute } = timeParts(trigger.time);
  const days = new Set(trigger.weekdays ?? []);
  const local = zonedParts(after, trigger.timezone);
  for (let offset = 0; offset <= MAX_SEARCH_DAYS; offset += 1) {
    const day = new Date(Date.UTC(local.year, local.month - 1, local.day + offset));
    if (!days.has(day.getUTCDay())) continue;
    const candidate = zonedTimeToDate(
      {
        year: day.getUTCFullYear(),
        month: day.getUTCMonth() + 1,
        day: day.getUTCDate(),
        hour,
        minute,
      },
      trigger.timezone,
    );
    if (candidate.getTime() <= after.getTime()) continue;
    if (start && candidate.getTime() < start.getTime()) continue;
    return withinBounds(candidate, end);
  }
  return null;
}

function nextMonthly(trigger: NormalTrigger, after: Date, start: Date | null, end: Date | null): Date | null {
  const { hour, minute } = timeParts(trigger.time);
  const dayOfMonth = trigger.dayOfMonth ?? 1;
  const local = zonedParts(after, trigger.timezone);
  for (let offset = 0; offset <= 240; offset += 1) {
    const month = new Date(Date.UTC(local.year, local.month - 1 + offset, 1));
    const year = month.getUTCFullYear();
    const monthIndex = month.getUTCMonth() + 1;
    const daysInMonth = new Date(Date.UTC(year, monthIndex, 0)).getUTCDate();
    // A monthly job on the 31st simply skips months that are shorter.
    if (dayOfMonth > daysInMonth) continue;
    const candidate = zonedTimeToDate({ year, month: monthIndex, day: dayOfMonth, hour, minute }, trigger.timezone);
    if (candidate.getTime() <= after.getTime()) continue;
    if (start && candidate.getTime() < start.getTime()) continue;
    return withinBounds(candidate, end);
  }
  return null;
}

function nextInterval(trigger: NormalTrigger, after: Date, createdAt: number, start: Date | null, end: Date | null): Date | null {
  const every = Math.max(1, trigger.every ?? 1);
  const step = every * UNIT_MS[trigger.unit ?? "minutes"];
  const base = start ? start.getTime() : createdAt;
  let candidate: number;
  if (base > after.getTime()) {
    candidate = base;
  } else {
    const steps = Math.floor((after.getTime() - base) / step) + 1;
    candidate = base + steps * step;
  }
  return withinBounds(new Date(candidate), end);
}

/**
 * First occurrence strictly after `after`, or null when the schedule is finished (past its end
 * date, or a one-time run that already happened).
 */
export function nextRunAfter(trigger: NormalTrigger, after: Date, createdAt: number): Date | null {
  const start = startOf(trigger);
  const end = endOf(trigger);
  if (end && after.getTime() >= end.getTime()) return null;

  switch (trigger.kind) {
    case "once": {
      const date = trigger.at ? localInputToDate(trigger.at, trigger.timezone) : null;
      if (!date) return null;
      if (date.getTime() <= after.getTime()) return null;
      return withinBounds(date, end);
    }
    case "interval":
      return nextInterval(trigger, after, createdAt, start, end);
    case "daily":
      return nextDaily(trigger, after, start, end);
    case "weekly":
      return nextWeekly(trigger, after, start, end);
    case "monthly":
      return nextMonthly(trigger, after, start, end);
    case "cron": {
      if (!trigger.expression) return null;
      let fields;
      try {
        fields = parseCron(trigger.expression);
      } catch {
        return null;
      }
      let cursor = after;
      if (start && start.getTime() > after.getTime()) {
        cursor = new Date(start.getTime() - 60_000);
      }
      const candidate = nextCronDate(fields, trigger.timezone, cursor);
      if (!candidate) return null;
      return withinBounds(candidate, end);
    }
    default:
      return null;
  }
}

/** The next `count` occurrences, used by the editor preview. */
export function nextRuns(trigger: NormalTrigger, after: Date, createdAt: number, count: number): Date[] {
  const out: Date[] = [];
  let cursor = after;
  for (let index = 0; index < count; index += 1) {
    const next = nextRunAfter(trigger, cursor, createdAt);
    if (!next) break;
    out.push(next);
    cursor = new Date(next.getTime() + 1000);
  }
  return out;
}
