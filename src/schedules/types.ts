/** Schedule records, input validation and the human descriptions shown in the UI. */

import { randomBytes } from "node:crypto";
import { isAbsolute } from "node:path";
import {
  formatInZone,
  isValidTimeZone,
  localInputToDate,
  parseCron,
  parseLocalInput,
  systemTimeZone,
  WEEKDAY_SHORT,
} from "./cron.ts";

export const SCHEDULE_METHODS = ["normal", "webhook"] as const;
export type ScheduleMethod = (typeof SCHEDULE_METHODS)[number];

export const TRIGGER_KINDS = ["once", "interval", "daily", "weekly", "monthly", "cron"] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

export const INTERVAL_UNITS = ["minutes", "hours", "days"] as const;
export type IntervalUnit = (typeof INTERVAL_UNITS)[number];

export interface NormalTrigger {
  kind: TriggerKind;
  timezone: string;
  /** One-time execution, local wall-clock `YYYY-MM-DDTHH:mm`. */
  at: string | null;
  /** Interval execution. */
  every: number | null;
  unit: IntervalUnit | null;
  /** Daily / weekly / monthly execution time, `HH:mm`. */
  time: string | null;
  /** Weekly execution days, 0 = Sunday. */
  weekdays: number[] | null;
  /** Monthly execution day of month. */
  dayOfMonth: number | null;
  /** Custom 5-field cron expression. */
  expression: string | null;
  /** Optional local wall-clock bounds. */
  startAt: string | null;
  endAt: string | null;
}

export const WEBHOOK_AUTH_MODES = ["secret", "hmac", "header"] as const;
export type WebhookAuthMode = (typeof WEBHOOK_AUTH_MODES)[number];

export const WEBHOOK_FILTER_OPERATORS = [
  "exists",
  "equals",
  "not_equals",
  "contains",
  "starts_with",
  "matches",
] as const;
export type WebhookFilterOperator = (typeof WEBHOOK_FILTER_OPERATORS)[number];

export interface WebhookFilter {
  /** Dotted path inside the JSON body, e.g. `action` or `issue.fields.project.key`. */
  path: string;
  operator: WebhookFilterOperator;
  value: string;
}

export interface WebhookConfig {
  /** Path token; part of the public URL. */
  secret: string;
  authMode: WebhookAuthMode;
  /** Header carrying the HMAC-SHA256 signature. */
  signatureHeader: string;
  /** Shared secret used for HMAC verification. */
  hmacSecret: string;
  /** Header-token authentication. */
  headerName: string;
  headerValue: string;
  /** HTTP methods the endpoint accepts. */
  methods: ("POST" | "GET")[];
  /** Header that names the event, exposed to the prompt as `{{event}}`. */
  eventHeader: string;
  filter: WebhookFilter | null;
  /** Minimum seconds between two webhook runs; 0 disables the cooldown. */
  cooldownSeconds: number;
  /** Hard cap on runs started in the last hour; 0 disables the cap. */
  maxRunsPerHour: number;
  /** Header used to drop duplicate deliveries inside the window. */
  idempotencyHeader: string;
  idempotencyWindowSeconds: number;
  /** Append the payload to the prompt when the prompt has no payload placeholder. */
  appendPayload: boolean;
}

export const RUN_TRIGGERS = ["schedule", "manual", "webhook", "test"] as const;
export type RunTrigger = (typeof RUN_TRIGGERS)[number];

export const RUN_STATUSES = ["running", "success", "error", "aborted", "interrupted", "skipped"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export interface ScheduleRecord {
  id: string;
  name: string;
  description: string;
  prompt: string;
  method: ScheduleMethod;
  enabled: boolean;
  /** Custom agent name, or null for the default agent. */
  agent: string | null;
  workspace: string;
  trigger: NormalTrigger;
  webhook: WebhookConfig | null;
  /** Abort a run that exceeds this many minutes; 0 = no limit. */
  maxRuntimeMinutes: number;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastStatus: RunStatus | null;
  lastError: string | null;
  runCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ScheduleRun {
  id: string;
  scheduleId: string;
  sessionId: string | null;
  trigger: RunTrigger;
  status: RunStatus;
  prompt: string;
  payload: string | null;
  error: string | null;
  idempotencyKey: string | null;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
}

export interface ScheduleView extends ScheduleRecord {
  activeRun: ScheduleRun | null;
  lastRun: ScheduleRun | null;
  webhookUrl: string | null;
  summary: string;
}

export interface ScheduleInput {
  name: string;
  description: string;
  prompt: string;
  method: ScheduleMethod;
  enabled: boolean;
  agent: string | null;
  workspace: string;
  trigger: NormalTrigger;
  webhook: WebhookConfig | null;
  maxRuntimeMinutes: number;
}

const NAME_MAX = 120;
const DESCRIPTION_MAX = 2000;
const PROMPT_MAX = 50_000;
const AGENT_MAX = 70;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

function text(value: unknown): string {
  return typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "";
}

function bool(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return fallback;
}

function intInRange(value: unknown, min: number, max: number, fallback: number, label: string): number {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${label} must be a whole number between ${min} and ${max}.`);
  }
  return parsed;
}

function headerName(value: unknown, fallback: string, label: string): string {
  const raw = text(value) || fallback;
  if (!HEADER_NAME.test(raw)) {
    throw new Error(`${label} must be 1–64 characters: letters, digits or hyphens.`);
  }
  return raw;
}

function newSecret(): string {
  return randomBytes(24).toString("base64url");
}

function clockTime(value: unknown): string {
  const raw = text(value);
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (!match) throw new Error("Choose a time of day (HH:MM).");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new Error("Choose a valid time of day.");
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function optionalLocal(value: unknown, label: string): string | null {
  const raw = text(value);
  if (!raw) return null;
  if (!parseLocalInput(raw)) throw new Error(`${label} must be a valid date and time.`);
  return raw;
}

/** Validate and normalize a trigger payload. Throws actionable messages. */
export function normalizeTrigger(raw: unknown, now = Date.now()): NormalTrigger {
  const input = (raw ?? {}) as Record<string, unknown>;
  const kind = TRIGGER_KINDS.includes(input.kind as TriggerKind) ? (input.kind as TriggerKind) : null;
  if (!kind) throw new Error(`Choose a schedule type: ${TRIGGER_KINDS.join(", ")}.`);

  const timezone = text(input.timezone) || systemTimeZone();
  if (!isValidTimeZone(timezone)) throw new Error(`“${timezone}” is not a valid IANA timezone.`);

  const trigger: NormalTrigger = {
    kind,
    timezone,
    at: null,
    every: null,
    unit: null,
    time: null,
    weekdays: null,
    dayOfMonth: null,
    expression: null,
    startAt: optionalLocal(input.startAt, "Start date"),
    endAt: optionalLocal(input.endAt, "End date"),
  };

  if (trigger.startAt && trigger.endAt) {
    const start = localInputToDate(trigger.startAt, timezone);
    const end = localInputToDate(trigger.endAt, timezone);
    if (start && end && end.getTime() <= start.getTime()) {
      throw new Error("The end date must be after the start date.");
    }
  }

  switch (kind) {
    case "once": {
      const at = optionalLocal(input.at, "Run date");
      if (!at) throw new Error("Choose the date and time for the one-time run.");
      const date = localInputToDate(at, timezone);
      if (!date) throw new Error("Choose a valid date and time for the one-time run.");
      if (date.getTime() <= now) throw new Error("Choose a date and time in the future for a one-time run.");
      trigger.at = at;
      break;
    }
    case "interval": {
      trigger.every = intInRange(input.every, 1, 100_000, 1, "The interval");
      const unit = text(input.unit) as IntervalUnit;
      if (!INTERVAL_UNITS.includes(unit)) throw new Error("Choose an interval unit: minutes, hours or days.");
      trigger.unit = unit;
      break;
    }
    case "daily":
      trigger.time = clockTime(input.time);
      break;
    case "weekly": {
      const rawDays = Array.isArray(input.weekdays) ? input.weekdays : [];
      const days = [...new Set(rawDays.map((day) => Number(day)))].filter(
        (day) => Number.isInteger(day) && day >= 0 && day <= 6,
      );
      if (!days.length) throw new Error("Select at least one weekday.");
      trigger.weekdays = days.sort((a, b) => a - b);
      trigger.time = clockTime(input.time);
      break;
    }
    case "monthly":
      trigger.dayOfMonth = intInRange(input.dayOfMonth, 1, 31, 1, "The day of the month");
      trigger.time = clockTime(input.time);
      break;
    case "cron": {
      const expression = text(input.expression);
      parseCron(expression);
      trigger.expression = expression;
      break;
    }
    default:
      break;
  }

  return trigger;
}

/** Validate and normalize a webhook configuration. Generates secrets that are missing. */
export function normalizeWebhook(raw: unknown, existing: WebhookConfig | null = null): WebhookConfig {
  const input = (raw ?? {}) as Record<string, unknown>;
  const authMode = WEBHOOK_AUTH_MODES.includes(input.authMode as WebhookAuthMode)
    ? (input.authMode as WebhookAuthMode)
    : "secret";

  const methods = (Array.isArray(input.methods) ? input.methods : ["POST"])
    .map((method) => String(method).toUpperCase())
    .filter((method): method is "POST" | "GET" => method === "POST" || method === "GET");
  if (!methods.length) throw new Error("Allow at least one HTTP method (POST or GET).");

  const rawFilter = (input.filter ?? null) as Record<string, unknown> | null;
  let filter: WebhookFilter | null = null;
  if (rawFilter && text(rawFilter.path)) {
    const operator = WEBHOOK_FILTER_OPERATORS.includes(rawFilter.operator as WebhookFilterOperator)
      ? (rawFilter.operator as WebhookFilterOperator)
      : "equals";
    const value = text(rawFilter.value);
    if (operator !== "exists" && !value) {
      throw new Error("Add the value the webhook filter compares against.");
    }
    filter = { path: text(rawFilter.path), operator, value };
  }

  const config: WebhookConfig = {
    secret: existing?.secret ?? newSecret(),
    authMode,
    signatureHeader: headerName(input.signatureHeader, existing?.signatureHeader ?? "X-Signature-256", "The signature header"),
    hmacSecret: text(input.hmacSecret) || existing?.hmacSecret || "",
    headerName: headerName(input.headerName, existing?.headerName ?? "X-Webhook-Token", "The auth header"),
    headerValue: text(input.headerValue) || existing?.headerValue || "",
    methods: [...new Set(methods)],
    eventHeader: headerName(input.eventHeader, existing?.eventHeader ?? "X-Event", "The event header"),
    filter,
    cooldownSeconds: intInRange(input.cooldownSeconds, 0, 86_400, 0, "The cooldown"),
    maxRunsPerHour: intInRange(input.maxRunsPerHour, 0, 100_000, 0, "The hourly limit"),
    idempotencyHeader: headerName(
      input.idempotencyHeader,
      existing?.idempotencyHeader ?? "Idempotency-Key",
      "The idempotency header",
    ),
    idempotencyWindowSeconds: intInRange(input.idempotencyWindowSeconds, 0, 86_400, 0, "The idempotency window"),
    appendPayload: bool(input.appendPayload, existing?.appendPayload ?? true),
  };

  if (config.authMode === "hmac" && !config.hmacSecret) config.hmacSecret = newSecret();
  if (config.authMode === "header" && !config.headerValue) {
    throw new Error("Add the token value senders must put in the auth header.");
  }
  return config;
}

export interface NormalizeScheduleOptions {
  now?: number;
  /** Existing record, so secrets and the workspace survive an edit. */
  existing?: ScheduleRecord | null;
  defaultWorkspace: string;
}

export function normalizeScheduleInput(raw: unknown, options: NormalizeScheduleOptions): ScheduleInput {
  const input = (raw ?? {}) as Record<string, unknown>;
  const name = text(input.name).replace(/\s+/g, " ");
  if (!name) throw new Error("Give the automation a name.");
  if (name.length > NAME_MAX) throw new Error(`The name must be ${NAME_MAX} characters or fewer.`);

  const description = text(input.description).replace(/[ \t]+/g, " ");
  if (description.length > DESCRIPTION_MAX) {
    throw new Error(`The description must be ${DESCRIPTION_MAX} characters or fewer.`);
  }

  const prompt = text(input.prompt);
  if (!prompt) throw new Error("Write the prompt that runs when this automation fires.");
  if (prompt.length > PROMPT_MAX) throw new Error(`The prompt must be ${PROMPT_MAX} characters or fewer.`);

  const method = SCHEDULE_METHODS.includes(input.method as ScheduleMethod)
    ? (input.method as ScheduleMethod)
    : "normal";

  const rawAgent = text(input.agent);
  if (rawAgent.length > AGENT_MAX) throw new Error("That custom agent name is too long.");
  const agent = rawAgent || null;

  const rawWorkspace = text(input.workspace) || options.existing?.workspace || options.defaultWorkspace;
  if (!isAbsolute(rawWorkspace)) throw new Error("The workspace must be an absolute path.");

  const now = options.now ?? Date.now();
  const trigger =
    method === "normal"
      ? normalizeTrigger(input.trigger, now)
      : (options.existing?.trigger ?? normalizeTrigger({ kind: "daily", time: "09:00" }, now));

  const webhook =
    method === "webhook" ? normalizeWebhook(input.webhook, options.existing?.webhook ?? null) : null;

  return {
    name,
    description,
    prompt,
    method,
    enabled: bool(input.enabled, options.existing?.enabled ?? true),
    agent,
    workspace: rawWorkspace,
    trigger,
    webhook,
    maxRuntimeMinutes: intInRange(input.maxRuntimeMinutes, 0, 1440, options.existing?.maxRuntimeMinutes ?? 60, "The run limit"),
  };
}

// ---- descriptions ---------------------------------------------------------

function plural(value: number, unit: string): string {
  return `${value} ${unit}${value === 1 ? "" : "s"}`;
}

/** One line describing when a normal schedule fires. */
export function describeTrigger(trigger: NormalTrigger): string {
  const parts: string[] = [];
  switch (trigger.kind) {
    case "once": {
      const date = trigger.at ? localInputToDate(trigger.at, trigger.timezone) : null;
      parts.push(date ? `Once on ${formatInZone(date, trigger.timezone)}` : "Once");
      break;
    }
    case "interval":
      parts.push(`Every ${plural(trigger.every ?? 1, (trigger.unit ?? "minutes").replace(/s$/, ""))}`);
      break;
    case "daily":
      parts.push(`Daily at ${trigger.time ?? "09:00"}`);
      break;
    case "weekly": {
      const days = (trigger.weekdays ?? []).map((day) => WEEKDAY_SHORT[day] ?? "?").join(", ");
      parts.push(`Weekly on ${days} at ${trigger.time ?? "09:00"}`);
      break;
    }
    case "monthly":
      parts.push(`Monthly on day ${trigger.dayOfMonth ?? 1} at ${trigger.time ?? "09:00"}`);
      break;
    case "cron":
      parts.push(`Cron “${trigger.expression ?? ""}”`);
      break;
    default:
      break;
  }
  parts.push(trigger.timezone);
  if (trigger.startAt) {
    const date = localInputToDate(trigger.startAt, trigger.timezone);
    if (date) parts.push(`from ${formatInZone(date, trigger.timezone, false)}`);
  }
  if (trigger.endAt) {
    const date = localInputToDate(trigger.endAt, trigger.timezone);
    if (date) parts.push(`until ${formatInZone(date, trigger.timezone, false)}`);
  }
  return parts.join(" · ");
}

export function describeWebhook(webhook: WebhookConfig | null): string {
  if (!webhook) return "Webhook";
  const auth =
    webhook.authMode === "hmac"
      ? `HMAC (${webhook.signatureHeader})`
      : webhook.authMode === "header"
        ? `Token (${webhook.headerName})`
        : "Secret URL";
  const extras: string[] = [auth, webhook.methods.join("/")];
  if (webhook.filter) extras.push(`filter ${webhook.filter.path}`);
  if (webhook.cooldownSeconds) extras.push(`${webhook.cooldownSeconds}s cooldown`);
  if (webhook.maxRunsPerHour) extras.push(`max ${webhook.maxRunsPerHour}/h`);
  return extras.join(" · ");
}

export function describeSchedule(schedule: ScheduleRecord): string {
  return schedule.method === "webhook" ? describeWebhook(schedule.webhook) : describeTrigger(schedule.trigger);
}

export function newScheduleSecret(): string {
  return newSecret();
}
