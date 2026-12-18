/**
 * Timezone-aware wall-clock and cron helpers.
 *
 * Schedules are stored as local wall-clock values plus an IANA timezone, so a 09:00 job stays
 * at 09:00 across DST changes. Everything here is dependency-free and built on `Intl`.
 */

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export const WEEKDAY_LABELS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sunday … 6 = Saturday. */
  weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== "string" || !timeZone.trim()) return false;
  try {
    formatterFor(timeZone.trim());
    return true;
  } catch {
    return false;
  }
}

export function systemTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** The wall-clock reading of an instant in a timezone. */
export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = formatterFor(timeZone).formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "0";
  return {
    year: Number(pick("year")),
    month: Number(pick("month")),
    day: Number(pick("day")),
    hour: Number(pick("hour")) % 24,
    minute: Number(pick("minute")),
    second: Number(pick("second")),
    weekday: WEEKDAY_INDEX[pick("weekday")] ?? 0,
  };
}

/** Offset of the zone at that instant, in milliseconds east of UTC. */
export function timeZoneOffsetMs(date: Date, timeZone: string): number {
  const parts = zonedParts(date, timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    date.getUTCMilliseconds(),
  );
  return asUtc - date.getTime();
}

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour?: number;
  minute?: number;
  second?: number;
}

/**
 * Convert a wall-clock reading in a timezone to an instant. Two passes settle the offset across a
 * DST boundary; a nonexistent time (spring forward) lands on the shifted instant instead of
 * throwing, which is what a scheduler should do.
 */
export function zonedTimeToDate(wall: WallClock, timeZone: string): Date {
  const target = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour ?? 0,
    wall.minute ?? 0,
    wall.second ?? 0,
  );
  const firstOffset = timeZoneOffsetMs(new Date(target), timeZone);
  const secondOffset = timeZoneOffsetMs(new Date(target - firstOffset), timeZone);
  return new Date(target - secondOffset);
}

const LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/** Parse an `<input type="datetime-local">` / date value into wall-clock parts. */
export function parseLocalInput(value: unknown): WallClock | null {
  if (typeof value !== "string") return null;
  const match = LOCAL_INPUT.exec(value.trim());
  if (!match) return null;
  const wall: WallClock = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4] ?? 0),
    minute: Number(match[5] ?? 0),
    second: Number(match[6] ?? 0),
  };
  if (wall.month < 1 || wall.month > 12 || wall.day < 1 || wall.day > 31) return null;
  if ((wall.hour ?? 0) > 23 || (wall.minute ?? 0) > 59) return null;
  return wall;
}

/** Interpret a local input value in a timezone. */
export function localInputToDate(value: unknown, timeZone: string): Date | null {
  const wall = parseLocalInput(value);
  return wall ? zonedTimeToDate(wall, timeZone) : null;
}

/** `YYYY-MM-DDTHH:mm` for a wall-clock reading, the value an `<input type="datetime-local">` wants. */
export function toLocalInput(wall: WallClock): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${wall.year}-${pad(wall.month)}-${pad(wall.day)}T${pad(wall.hour ?? 0)}:${pad(wall.minute ?? 0)}`;
}

export function formatInZone(date: Date, timeZone: string, withTime = true): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      dateStyle: "medium",
      ...(withTime ? { timeStyle: "short" } : {}),
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

// ---- cron -----------------------------------------------------------------

export interface CronFields {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  /** True when the field was not a bare `*`, which changes how day-of-month/day-of-week combine. */
  domRestricted: boolean;
  dowRestricted: boolean;
}

const CRON_ALIASES: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

const MONTH_NAMES: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const DAY_NAMES: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

function replaceNames(field: string, names: Record<string, number>): string {
  return field.replace(/[a-z]{3}/gi, (match) => {
    const value = names[match.toLowerCase()];
    return value === undefined ? match : String(value);
  });
}

function expandField(
  raw: string,
  min: number,
  max: number,
  label: string,
  options: { names?: Record<string, number>; wrapSeven?: boolean } = {},
): { values: Set<number>; restricted: boolean } {
  const text = (options.names ? replaceNames(raw, options.names) : raw).trim();
  if (!text) throw new Error(`The ${label} field is empty.`);
  const values = new Set<number>();
  let restricted = false;

  for (const part of text.split(",")) {
    const token = part.trim();
    if (!token) throw new Error(`The ${label} field has an empty list item.`);
    if (token === "*" || token === "?") continue;
    restricted = true;

    const [rangePart = "", stepPart] = token.split("/");
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) {
      throw new Error(`The ${label} field has an invalid step in “${token}”.`);
    }

    let start = min;
    let end = max;
    if (rangePart !== "*" && rangePart !== "?") {
      const bounds = rangePart.split("-");
      if (bounds.length === 1) {
        start = Number(bounds[0]);
        end = stepPart === undefined ? start : max;
      } else if (bounds.length === 2) {
        start = Number(bounds[0]);
        end = Number(bounds[1]);
      } else {
        throw new Error(`The ${label} field has an invalid range “${token}”.`);
      }
    }

    const upper = options.wrapSeven ? 7 : max;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > upper || start > end) {
      throw new Error(`The ${label} field must use values between ${min} and ${upper}.`);
    }
    for (let value = start; value <= end; value += step) {
      values.add(options.wrapSeven && value === 7 ? 0 : value);
    }
  }

  if (!restricted) {
    for (let value = min; value <= max; value += 1) values.add(value);
  }
  return { values, restricted };
}

/** Parse a standard 5-field cron expression (minute hour day-of-month month day-of-week). */
export function parseCron(expression: unknown): CronFields {
  if (typeof expression !== "string" || !expression.trim()) {
    throw new Error("Write a cron expression, for example “0 9 * * 1-5”.");
  }
  const source = expression.trim().toLowerCase();
  const expanded = CRON_ALIASES[source] ?? source;
  const fields = expanded.split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(
      `A cron expression needs 5 fields (minute hour day-of-month month day-of-week), got ${fields.length}.`,
    );
  }
  const minutes = expandField(fields[0] ?? "", 0, 59, "minute");
  const hours = expandField(fields[1] ?? "", 0, 23, "hour");
  const daysOfMonth = expandField(fields[2] ?? "", 1, 31, "day-of-month");
  const months = expandField(fields[3] ?? "", 1, 12, "month", { names: MONTH_NAMES });
  const daysOfWeek = expandField(fields[4] ?? "", 0, 6, "day-of-week", { names: DAY_NAMES, wrapSeven: true });
  return {
    minutes: minutes.values,
    hours: hours.values,
    daysOfMonth: daysOfMonth.values,
    months: months.values,
    daysOfWeek: daysOfWeek.values,
    domRestricted: daysOfMonth.restricted,
    dowRestricted: daysOfWeek.restricted,
  };
}

const MAX_CRON_DAYS = 366 * 8;

/**
 * First cron occurrence strictly after `after`, read in `timeZone`.
 * Walks calendar days instead of minutes so rare expressions stay cheap.
 */
export function nextCronDate(fields: CronFields, timeZone: string, after: Date): Date | null {
  const start = new Date(Math.floor(after.getTime() / 60_000) * 60_000 + 60_000);
  const startParts = zonedParts(start, timeZone);

  for (let offset = 0; offset < MAX_CRON_DAYS; offset += 1) {
    const day = new Date(Date.UTC(startParts.year, startParts.month - 1, startParts.day + offset));
    const year = day.getUTCFullYear();
    const month = day.getUTCMonth() + 1;
    const date = day.getUTCDate();
    if (!fields.months.has(month)) continue;

    const dayOfWeek = day.getUTCDay();
    const domOk = fields.daysOfMonth.has(date);
    const dowOk = fields.daysOfWeek.has(dayOfWeek);
    // Vixie cron: when both day fields are restricted, either one may match.
    const dayOk =
      fields.domRestricted && fields.dowRestricted ? domOk || dowOk : domOk && dowOk;
    if (!dayOk) continue;

    const first = offset === 0;
    for (let hour = first ? startParts.hour : 0; hour <= 23; hour += 1) {
      if (!fields.hours.has(hour)) continue;
      const firstMinute = first && hour === startParts.hour ? startParts.minute : 0;
      for (let minute = firstMinute; minute <= 59; minute += 1) {
        if (!fields.minutes.has(minute)) continue;
        const candidate = zonedTimeToDate({ year, month, day: date, hour, minute }, timeZone);
        if (candidate.getTime() > after.getTime()) return candidate;
      }
    }
  }
  return null;
}

/** The next `count` occurrences of a cron expression. */
export function nextCronDates(expression: string, timeZone: string, after: Date, count: number): Date[] {
  const fields = parseCron(expression);
  const out: Date[] = [];
  let cursor = after;
  for (let index = 0; index < count; index += 1) {
    const next = nextCronDate(fields, timeZone, cursor);
    if (!next) break;
    out.push(next);
    cursor = next;
  }
  return out;
}
