/** Automation runtime: the scheduler tick, run lifecycle, webhook dispatch and history. */

import { datadir } from "../datadir/index.ts";
import { publish } from "../session/bus.ts";
import { manager as sessionManager } from "../session/manager.ts";
import { newId, newSessionId } from "../util/ids.ts";
import { createLogger } from "../util/logger.ts";
import { nextRunAfter } from "./next.ts";
import { scheduleStore } from "./store.ts";
import {
  describeSchedule,
  newScheduleSecret,
  normalizeScheduleInput,
  type RunStatus,
  type RunTrigger,
  type ScheduleRecord,
  type ScheduleRun,
  type ScheduleView,
} from "./types.ts";
import {
  headerValue,
  matchFilter,
  renderWebhookPrompt,
  secretMatches,
  verifyWebhookAuth,
  webhookEventName,
  webhookPayloadRecord,
  type WebhookRequest,
} from "./webhook.ts";

const log = createLogger("schedules");
const TICK_MS = 15_000;
const ACTIVE_POLL_MS = 5_000;

interface ActiveRun {
  runId: string;
  sessionId: string;
  startedAt: number;
  unsubscribe: (() => void) | null;
  timeout: NodeJS.Timeout | null;
  finalize: (status: RunStatus, error?: string) => Promise<void>;
}

function mapSessionStatus(status: string): RunStatus {
  if (status === "idle") return "success";
  if (status === "aborted") return "aborted";
  if (status === "interrupted") return "interrupted";
  return "error";
}

function emptyRun(schedule: ScheduleRecord, trigger: RunTrigger, prompt: string): ScheduleRun {
  return {
    id: newId("srun"),
    scheduleId: schedule.id,
    sessionId: null,
    trigger,
    status: "running",
    prompt: prompt.slice(0, 20_000),
    payload: null,
    error: null,
    idempotencyKey: null,
    startedAt: Date.now(),
    finishedAt: null,
    durationMs: null,
  };
}

class ScheduleManager {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private active = new Map<string, ActiveRun>();

  async init(): Promise<void> {
    const interrupted = await scheduleStore.markRunningInterrupted();
    if (interrupted) log.info(`marked ${interrupted} schedule run(s) as interrupted after restart`);
    await this.recover();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
    void this.tick();
  }

  /** Give every enabled normal schedule a next run, so nothing is stranded after a restart. */
  private async recover(): Promise<void> {
    const schedules = await scheduleStore.list();
    for (const schedule of schedules) {
      if (schedule.method !== "normal" || !schedule.enabled) continue;
      // A due timestamp is left alone: the first tick catches it up once.
      if (schedule.nextRunAt !== null) continue;
      const next = nextRunAfter(schedule.trigger, new Date(), schedule.createdAt);
      await scheduleStore
        .update(schedule.id, { nextRunAt: next ? next.getTime() : null, enabled: Boolean(next) })
        .catch(() => {});
    }
  }

  // ---- views --------------------------------------------------------------

  private view(schedule: ScheduleRecord, lastRun: ScheduleRun | null, activeRun: ScheduleRun | null): ScheduleView {
    return {
      ...schedule,
      summary: describeSchedule(schedule),
      webhookUrl:
        schedule.method === "webhook" && schedule.webhook
          ? `/api/automations/hooks/${schedule.id}/${schedule.webhook.secret}`
          : null,
      activeRun,
      lastRun,
    };
  }

  private async runningBySchedule(): Promise<Map<string, ScheduleRun>> {
    const runs = await scheduleStore.runningRuns().catch(() => []);
    return new Map(runs.map((run) => [run.scheduleId, run]));
  }

  async list(): Promise<ScheduleView[]> {
    const [schedules, latest, running] = await Promise.all([
      scheduleStore.list(),
      scheduleStore.latestRuns(),
      this.runningBySchedule(),
    ]);
    return schedules.map((schedule) =>
      this.view(schedule, latest.get(schedule.id) ?? null, running.get(schedule.id) ?? null),
    );
  }

  async get(id: string): Promise<{ schedule: ScheduleView; runs: ScheduleRun[] } | null> {
    const schedule = await scheduleStore.get(id);
    if (!schedule) return null;
    const [lastRun, running, runs] = await Promise.all([
      scheduleStore.lastRun(id),
      this.runningBySchedule(),
      scheduleStore.listRuns(id, 100),
    ]);
    return { schedule: this.view(schedule, lastRun, running.get(id) ?? null), runs };
  }

  async runs(id: string, limit = 50): Promise<ScheduleRun[]> {
    return scheduleStore.listRuns(id, limit);
  }

  activeRun(id: string): { runId: string; sessionId: string; startedAt: number } | null {
    const entry = this.active.get(id);
    return entry ? { runId: entry.runId, sessionId: entry.sessionId, startedAt: entry.startedAt } : null;
  }

  // ---- mutations ----------------------------------------------------------

  async create(input: unknown, defaultWorkspace = datadir.defaultWorkspace): Promise<ScheduleView> {
    const normalized = normalizeScheduleInput(input, { defaultWorkspace });
    const now = Date.now();
    const next =
      normalized.method === "normal" ? nextRunAfter(normalized.trigger, new Date(now), now) : null;
    if (normalized.method === "normal" && normalized.enabled && !next) {
      throw new Error(
        "This schedule has no upcoming run. Check the date, the start and end bounds and the cron expression.",
      );
    }
    const record: ScheduleRecord = {
      ...normalized,
      id: newSessionId(24),
      enabled: normalized.method === "normal" ? normalized.enabled && Boolean(next) : normalized.enabled,
      nextRunAt: next ? next.getTime() : null,
      lastRunAt: null,
      lastStatus: null,
      lastError: null,
      runCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await scheduleStore.create(record);
    publish({ type: "schedule", id: record.id });
    return this.view(record, null, null);
  }

  async update(
    id: string,
    input: unknown,
    defaultWorkspace = datadir.defaultWorkspace,
  ): Promise<ScheduleView> {
    const existing = await scheduleStore.get(id);
    if (!existing) throw new Error("Automation not found.");
    const normalized = normalizeScheduleInput(input, { defaultWorkspace, existing });
    const next =
      normalized.method === "normal"
        ? nextRunAfter(normalized.trigger, new Date(), existing.createdAt)
        : null;
    if (normalized.method === "normal" && normalized.enabled && !next) {
      throw new Error(
        "This schedule has no upcoming run. Check the date, the start and end bounds and the cron expression.",
      );
    }
    const enabled = normalized.method === "normal" ? normalized.enabled && Boolean(next) : normalized.enabled;
    await scheduleStore.update(id, {
      ...normalized,
      enabled,
      nextRunAt: normalized.method === "normal" ? (next?.getTime() ?? null) : null,
    });
    publish({ type: "schedule", id });
    const updated = (await scheduleStore.get(id))!;
    return this.view(updated, await scheduleStore.lastRun(id), (await this.runningBySchedule()).get(id) ?? null);
  }

  async setEnabled(id: string, enabled: boolean): Promise<ScheduleView> {
    const existing = await scheduleStore.get(id);
    if (!existing) throw new Error("Automation not found.");
    let nextRunAt = existing.nextRunAt;
    if (existing.method === "normal") {
      if (enabled) {
        const next = nextRunAfter(existing.trigger, new Date(), existing.createdAt);
        if (!next) {
          throw new Error(
            "This schedule has no upcoming run. Edit the date, the start and end bounds or the cron expression.",
          );
        }
        nextRunAt = next.getTime();
      } else {
        nextRunAt = null;
      }
    }
    await scheduleStore.update(id, { enabled, nextRunAt });
    publish({ type: "schedule", id });
    const updated = (await scheduleStore.get(id))!;
    return this.view(updated, await scheduleStore.lastRun(id), (await this.runningBySchedule()).get(id) ?? null);
  }

  async duplicate(id: string): Promise<ScheduleView> {
    const existing = await scheduleStore.get(id);
    if (!existing) throw new Error("Automation not found.");
    const now = Date.now();
    const next =
      existing.method === "normal" ? nextRunAfter(existing.trigger, new Date(now), now) : null;
    const copy: ScheduleRecord = {
      ...existing,
      id: newSessionId(24),
      name: `${existing.name} (copy)`.slice(0, 120),
      // A copy starts paused so it can be reviewed before it fires.
      enabled: false,
      nextRunAt: existing.method === "normal" ? (next?.getTime() ?? null) : null,
      lastRunAt: null,
      lastStatus: null,
      lastError: null,
      runCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await scheduleStore.create(copy);
    publish({ type: "schedule", id: copy.id });
    return this.view(copy, null, null);
  }

  async rotateSecret(id: string): Promise<ScheduleView> {
    const existing = await scheduleStore.get(id);
    if (!existing) throw new Error("Automation not found.");
    if (!existing.webhook) throw new Error("This automation is not a webhook.");
    const webhook = {
      ...existing.webhook,
      secret: newScheduleSecret(),
      hmacSecret: existing.webhook.authMode === "hmac" ? newScheduleSecret() : existing.webhook.hmacSecret,
    };
    await scheduleStore.update(id, { webhook });
    publish({ type: "schedule", id });
    const updated = (await scheduleStore.get(id))!;
    return this.view(updated, await scheduleStore.lastRun(id), (await this.runningBySchedule()).get(id) ?? null);
  }

  async remove(id: string): Promise<boolean> {
    if (this.active.has(id)) await this.stop(id);
    const existing = await scheduleStore.get(id);
    if (!existing) return false;
    await scheduleStore.remove(id);
    publish({ type: "schedule", id });
    return true;
  }

  async runNow(id: string): Promise<ScheduleRun> {
    const schedule = await scheduleStore.get(id);
    if (!schedule) throw new Error("Automation not found.");
    if (this.active.has(id)) throw new Error("This automation is already running. Stop it before starting another run.");
    return this.execute(schedule, { trigger: "manual" });
  }

  /** Send a representative payload through the same template path, without touching the URL. */
  async testWebhook(id: string): Promise<ScheduleRun> {
    const schedule = await scheduleStore.get(id);
    if (!schedule) throw new Error("Automation not found.");
    if (!schedule.webhook) throw new Error("This automation is not a webhook.");
    if (this.active.has(id)) throw new Error("This automation is already running. Stop it before starting another run.");
    const sample = {
      event: "test",
      message: "Test event from the Mistgram automation page.",
      automation: schedule.name,
      sentAt: new Date().toISOString(),
    };
    const bodyText = JSON.stringify(sample, null, 2);
    const request: WebhookRequest = {
      method: "POST",
      headers: { "content-type": "application/json", "x-event": "test" },
      query: {},
      bodyText,
      body: sample,
    };
    const prompt = renderWebhookPrompt(schedule.prompt, schedule.webhook, request);
    return this.execute(schedule, {
      trigger: "test",
      prompt,
      payload: webhookPayloadRecord(request),
    });
  }

  async stop(id: string): Promise<boolean> {
    const entry = this.active.get(id);
    if (!entry) return false;
    await entry.finalize("aborted", "Stopped by the user.");
    await sessionManager.abort(entry.sessionId).catch(() => false);
    return true;
  }

  // ---- webhook ------------------------------------------------------------

  async triggerWebhook(
    id: string,
    secret: string,
    request: WebhookRequest,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const schedule = await scheduleStore.get(id);
    if (!schedule || schedule.method !== "webhook" || !schedule.webhook) {
      return { status: 404, body: { error: "Unknown webhook automation." } };
    }
    if (!secretMatches(schedule.webhook.secret, secret)) {
      return { status: 401, body: { error: "Invalid webhook secret." } };
    }
    if (!schedule.enabled) {
      return { status: 403, body: { error: "This automation is paused." } };
    }
    const auth = verifyWebhookAuth(schedule.webhook, request);
    if (!auth.ok) return { status: auth.status, body: { error: auth.message } };
    if (!matchFilter(schedule.webhook.filter, request.body)) {
      return { status: 202, body: { ok: true, skipped: "filter" } };
    }

    const now = Date.now();
    const idempotencyKey =
      schedule.webhook.idempotencyWindowSeconds > 0
        ? headerValue(request.headers, schedule.webhook.idempotencyHeader).trim()
        : "";
    if (idempotencyKey) {
      const duplicate = await scheduleStore.findIdempotent(
        id,
        idempotencyKey,
        now - schedule.webhook.idempotencyWindowSeconds * 1000,
      );
      if (duplicate) {
        return {
          status: 202,
          body: { ok: true, duplicate: true, runId: duplicate.id, sessionId: duplicate.sessionId },
        };
      }
    }

    if (schedule.webhook.cooldownSeconds > 0 && schedule.lastRunAt) {
      const elapsed = now - schedule.lastRunAt;
      const cooldown = schedule.webhook.cooldownSeconds * 1000;
      if (elapsed < cooldown) {
        return {
          status: 429,
          body: { error: "Cooldown active.", retryAfter: Math.ceil((cooldown - elapsed) / 1000) },
        };
      }
    }
    if (schedule.webhook.maxRunsPerHour > 0) {
      const count = await scheduleStore.countRunsSince(id, now - 3_600_000, "webhook");
      if (count >= schedule.webhook.maxRunsPerHour) {
        return { status: 429, body: { error: "Hourly run limit reached.", retryAfter: 3600 } };
      }
    }
    if (this.active.has(id)) {
      return { status: 409, body: { error: "A run is already in progress for this automation." } };
    }

    const prompt = renderWebhookPrompt(schedule.prompt, schedule.webhook, request);
    const run = await this.execute(schedule, {
      trigger: "webhook",
      prompt,
      payload: webhookPayloadRecord(request),
      idempotencyKey: idempotencyKey || null,
    });
    return {
      status: 202,
      body: {
        ok: true,
        runId: run.id,
        sessionId: run.sessionId,
        event: webhookEventName(schedule.webhook, request),
      },
    };
  }

  // ---- execution ----------------------------------------------------------

  private async execute(
    schedule: ScheduleRecord,
    opts: { trigger: RunTrigger; prompt?: string; payload?: string | null; idempotencyKey?: string | null },
  ): Promise<ScheduleRun> {
    if (this.active.has(schedule.id)) {
      throw new Error("This automation is already running. Stop it before starting another run.");
    }
    const prompt = opts.prompt ?? schedule.prompt;
    const run = emptyRun(schedule, opts.trigger, prompt);
    run.payload = opts.payload ?? null;
    run.idempotencyKey = opts.idempotencyKey ?? null;

    let sessionId: string | null = null;
    try {
      const session = await sessionManager.create({
        workspace: schedule.workspace,
        customAgent: schedule.agent,
        title: schedule.name,
        scheduleId: schedule.id,
      });
      sessionId = session.id;
    } catch (err) {
      const message = (err as Error).message;
      run.status = "error";
      run.error = message;
      run.finishedAt = Date.now();
      run.durationMs = 0;
      await scheduleStore.createRun(run);
      await scheduleStore.update(schedule.id, {
        lastRunAt: run.startedAt,
        lastStatus: "error",
        lastError: message,
        runCount: schedule.runCount + 1,
      });
      publish({ type: "schedule_run", id: run.id, status: "error" });
      publish({ type: "schedule", id: schedule.id });
      return run;
    }

    run.sessionId = sessionId;
    await scheduleStore.createRun(run);
    await scheduleStore.update(schedule.id, {
      lastRunAt: run.startedAt,
      lastStatus: "running",
      lastError: null,
      runCount: schedule.runCount + 1,
    });
    publish({ type: "schedule_run", id: run.id, sessionId, status: "running" });
    publish({ type: "schedule", id: schedule.id });

    const live = await sessionManager.getOrLoad(sessionId);
    let finished = false;
    let lastError: string | null = null;
    let poll: NodeJS.Timeout | null = null;

    const finalize = async (status: RunStatus, error?: string) => {
      if (finished) return;
      finished = true;
      if (poll) clearInterval(poll);
      const entry = this.active.get(schedule.id);
      if (entry?.timeout) clearTimeout(entry.timeout);
      entry?.unsubscribe?.();
      this.active.delete(schedule.id);
      const finishedAt = Date.now();
      await scheduleStore
        .finishRun(run.id, { status, error: error ?? null, finishedAt, durationMs: finishedAt - run.startedAt })
        .catch((err) => log.warn(`could not finish run ${run.id}: ${(err as Error).message}`));
      await scheduleStore
        .update(schedule.id, { lastStatus: status, lastError: error ?? null })
        .catch(() => {});
      publish({ type: "schedule_run", id: run.id, sessionId, status });
      publish({ type: "schedule", id: schedule.id });
      void sessionManager.broadcastList().catch(() => {});
    };

    const entry: ActiveRun = {
      runId: run.id,
      sessionId,
      startedAt: run.startedAt,
      unsubscribe: null,
      timeout: null,
      finalize,
    };
    this.active.set(schedule.id, entry);

    if (live) {
      entry.unsubscribe = live.subscribe((row) => {
        if (row.type === "error") {
          try {
            lastError = String(JSON.parse(row.data).message ?? "") || lastError;
          } catch {
            // ignore malformed rows
          }
          return;
        }
        if (row.type !== "status") return;
        try {
          const status = String(JSON.parse(row.data).status ?? "");
          if (!status || status === "running") return;
          const next = mapSessionStatus(status);
          void finalize(next, next === "success" ? undefined : lastError ?? `The run ended with status “${status}”.`);
        } catch {
          // ignore malformed rows
        }
      });
    }

    if (schedule.maxRuntimeMinutes > 0) {
      entry.timeout = setTimeout(() => {
        const message = `Stopped after ${schedule.maxRuntimeMinutes} minute(s): the run exceeded its limit.`;
        void finalize("error", message).then(() => sessionManager.abort(sessionId!).catch(() => false));
      }, schedule.maxRuntimeMinutes * 60_000);
      entry.timeout.unref?.();
    }

    // Safety net: if the session ends before the subscription was attached (or without emitting
    // a status change), poll once so a run can never stay "running" forever.
    poll = setInterval(() => {
      if (finished) return;
      void sessionManager
        .getOrLoad(sessionId!)
        .then((session) => {
          if (!session || session.running || session.status === "running") return;
          const next = mapSessionStatus(session.status);
          void finalize(
            next,
            next === "success" ? undefined : lastError ?? `The run ended with status “${session.status}”.`,
          );
        })
        .catch(() => {});
    }, ACTIVE_POLL_MS);
    poll.unref?.();

    try {
      await sessionManager.start(sessionId, prompt);
    } catch (err) {
      await finalize("error", (err as Error).message);
      return run;
    }

    // `status` only becomes "running" inside the agent's first iteration, so the session's
    // `running` flag is what tells us whether the run already finished before we subscribed.
    if (live && !live.running && live.status !== "running") {
      const next = mapSessionStatus(live.status);
      await finalize(
        next,
        next === "success" ? undefined : lastError ?? `The run ended with status “${live.status}”.`,
      );
    }
    return run;
  }

  // ---- scheduler ----------------------------------------------------------

  /** Fire every due schedule once, then move it to its next occurrence. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = Date.now();
      const due = await scheduleStore.listDue(now, 25);
      for (const schedule of due) {
        const after = new Date(Math.max(now, schedule.nextRunAt ?? now));
        const next = nextRunAfter(schedule.trigger, after, schedule.createdAt);
        await scheduleStore
          .update(schedule.id, {
            nextRunAt: next ? next.getTime() : null,
            lastRunAt: now,
            enabled: next ? schedule.enabled : false,
          })
          .catch(() => {});
        publish({ type: "schedule", id: schedule.id });
        if (this.active.has(schedule.id)) {
          const skipped = emptyRun(schedule, "schedule", schedule.prompt);
          skipped.status = "skipped";
          skipped.error = "Skipped because the previous run is still active.";
          skipped.finishedAt = skipped.startedAt;
          skipped.durationMs = 0;
          await scheduleStore.createRun(skipped).catch(() => {});
          await scheduleStore
            .update(schedule.id, {
              runCount: schedule.runCount + 1,
              lastStatus: "skipped",
              lastError: skipped.error,
            })
            .catch(() => {});
          publish({ type: "schedule_run", id: skipped.id, status: "skipped" });
          continue;
        }
        void this.execute(schedule, { trigger: "schedule" }).catch((err) =>
          log.error(`schedule ${schedule.id} failed to start: ${(err as Error).message}`),
        );
      }
    } catch (err) {
      log.error(`scheduler tick failed: ${(err as Error).message}`);
    } finally {
      this.ticking = false;
    }
  }

  async shutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const entry of this.active.values()) {
      if (entry.timeout) clearTimeout(entry.timeout);
      entry.unsubscribe?.();
    }
    this.active.clear();
  }
}

export const scheduleManager = new ScheduleManager();
