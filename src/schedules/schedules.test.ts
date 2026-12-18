import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-schedules-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../datadir/index.ts");
const { db } = await import("../db/index.ts");
const { nextCronDates, parseCron, zonedParts, zonedTimeToDate } = await import("./cron.ts");
const { nextRunAfter, nextRuns } = await import("./next.ts");
const { normalizeScheduleInput, normalizeTrigger, describeTrigger } = await import("./types.ts");
const { matchFilter, renderWebhookPrompt, verifyWebhookAuth } = await import("./webhook.ts");
const { scheduleStore } = await import("./store.ts");
const { scheduleManager } = await import("./manager.ts");
const { manager: sessionManager } = await import("../session/manager.ts");
const { repo } = await import("../db/repo.ts");

ensureDatadir();
await db.init();

after(async () => {
  await scheduleManager.shutdown();
  await sessionManager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

function utc(value: string): Date {
  return new Date(value);
}

// ---- cron + timezone -------------------------------------------------------

test("cron parses ranges, steps, lists and names", () => {
  const fields = parseCron("*/15 9-17 * * MON-FRI");
  assert.deepEqual([...fields.minutes], [0, 15, 30, 45]);
  assert.deepEqual([...fields.hours], [9, 10, 11, 12, 13, 14, 15, 16, 17]);
  assert.deepEqual([...fields.daysOfWeek], [1, 2, 3, 4, 5]);
  assert.equal(fields.domRestricted, false);
  assert.equal(fields.dowRestricted, true);
});

test("cron rejects malformed expressions with an actionable message", () => {
  assert.throws(() => parseCron("0 9 * *"), /5 fields/);
  assert.throws(() => parseCron("0 25 * * *"), /between 0 and 23/);
  assert.throws(() => parseCron("*/0 * * * *"), /invalid step/);
  assert.throws(() => parseCron(""), /cron expression/);
});

test("cron next occurrence honours the timezone and weekday", () => {
  // 2026-01-01 is a Thursday; the next weekday 09:00 UTC is Friday the 2nd.
  const next = nextCronDates("0 9 * * 1-5", "UTC", utc("2026-01-01T10:00:00Z"), 2);
  assert.equal(next[0]?.toISOString(), "2026-01-02T09:00:00.000Z");
  assert.equal(next[1]?.toISOString(), "2026-01-05T09:00:00.000Z");
});

test("a daily wall-clock schedule keeps 09:00 local across a DST change", () => {
  const trigger = normalizeTrigger({ kind: "daily", time: "09:00", timezone: "America/New_York" }, Date.parse("2026-03-01T00:00:00Z"));
  const before = nextRunAfter(trigger, utc("2026-03-07T00:00:00Z"), Date.now());
  const afterDst = nextRunAfter(trigger, utc("2026-03-08T00:00:00Z"), Date.now());
  // EST is UTC-5, EDT is UTC-4.
  assert.equal(before?.toISOString(), "2026-03-07T14:00:00.000Z");
  assert.equal(afterDst?.toISOString(), "2026-03-08T13:00:00.000Z");
  assert.equal(zonedParts(afterDst!, "America/New_York").hour, 9);
});

test("monthly schedules skip months that are too short", () => {
  const trigger = normalizeTrigger({ kind: "monthly", dayOfMonth: 31, time: "08:30", timezone: "UTC" });
  const next = nextRunAfter(trigger, utc("2026-02-01T00:00:00Z"), Date.now());
  assert.equal(next?.toISOString(), "2026-03-31T08:30:00.000Z");
});

test("interval schedules stay aligned to their start", () => {
  const start = Date.parse("2026-01-01T00:00:00Z");
  const trigger = normalizeTrigger({ kind: "interval", every: 6, unit: "hours", timezone: "UTC" });
  const next = nextRunAfter(trigger, utc("2026-01-01T07:00:00Z"), start);
  assert.equal(next?.toISOString(), "2026-01-01T12:00:00.000Z");
});

test("weekly schedules fire on the selected weekdays only", () => {
  const trigger = normalizeTrigger({ kind: "weekly", weekdays: [1, 3, 5], time: "07:15", timezone: "UTC" });
  // 2026-01-01 is Thursday, so the next Mon/Wed/Fri is Friday the 2nd.
  const next = nextRunAfter(trigger, utc("2026-01-01T12:00:00Z"), Date.now());
  assert.equal(next?.toISOString(), "2026-01-02T07:15:00.000Z");
  assert.match(describeTrigger(trigger), /Weekly on Mon, Wed, Fri at 07:15/);
});

test("start and end bounds limit a schedule", () => {
  const trigger = normalizeTrigger({
    kind: "daily",
    time: "09:00",
    timezone: "UTC",
    startAt: "2026-02-01T00:00",
    endAt: "2026-02-03T12:00",
  });
  const first = nextRunAfter(trigger, utc("2026-01-01T00:00:00Z"), Date.now());
  assert.equal(first?.toISOString(), "2026-02-01T09:00:00.000Z");
  const last = nextRunAfter(trigger, utc("2026-02-02T10:00:00Z"), Date.now());
  assert.equal(last?.toISOString(), "2026-02-03T09:00:00.000Z");
  assert.equal(nextRunAfter(trigger, utc("2026-02-03T09:00:00Z"), Date.now()), null);
});

test("a one-time run never repeats", () => {
  const at = "2026-05-01T12:00";
  const trigger = normalizeTrigger({ kind: "once", at, timezone: "UTC" }, Date.parse("2026-04-01T00:00:00Z"));
  const next = nextRunAfter(trigger, utc("2026-04-01T00:00:00Z"), Date.now());
  assert.equal(next?.toISOString(), "2026-05-01T12:00:00.000Z");
  assert.equal(nextRunAfter(trigger, utc("2026-05-01T12:00:01Z"), Date.now()), null);
});

test("preview returns several upcoming runs", () => {
  const trigger = normalizeTrigger({ kind: "daily", time: "06:00", timezone: "UTC" });
  const runs = nextRuns(trigger, utc("2026-01-01T00:00:00Z"), Date.now(), 3);
  assert.deepEqual(
    runs.map((date) => date.toISOString()),
    ["2026-01-01T06:00:00.000Z", "2026-01-02T06:00:00.000Z", "2026-01-03T06:00:00.000Z"],
  );
});

// ---- validation ------------------------------------------------------------

test("validation rejects impossible or incomplete schedules", () => {
  const base = { name: "Nightly", prompt: "Do it", workspace: root, defaultWorkspace: root };
  assert.throws(
    () => normalizeScheduleInput({ ...base, trigger: { kind: "weekly", weekdays: [], time: "09:00" } }, { defaultWorkspace: root }),
    /at least one weekday/,
  );
  assert.throws(
    () => normalizeScheduleInput({ ...base, trigger: { kind: "cron", expression: "nope" } }, { defaultWorkspace: root }),
    /5 fields/,
  );
  assert.throws(
    () =>
      normalizeScheduleInput(
        { ...base, trigger: { kind: "once", at: "2020-01-01T00:00" } },
        { defaultWorkspace: root, now: Date.parse("2026-01-01T00:00:00Z") },
      ),
    /future/,
  );
  assert.throws(
    () =>
      normalizeScheduleInput(
        { ...base, trigger: { kind: "daily", time: "09:00", startAt: "2026-02-02T00:00", endAt: "2026-02-01T00:00" } },
        { defaultWorkspace: root },
      ),
    /end date must be after/,
  );
  assert.throws(
    () => normalizeScheduleInput({ ...base, name: "" }, { defaultWorkspace: root }),
    /name/,
  );
  assert.throws(
    () => normalizeScheduleInput({ ...base, prompt: "" }, { defaultWorkspace: root }),
    /prompt/,
  );
});

test("webhook validation generates the secrets it needs", () => {
  const input = normalizeScheduleInput(
    {
      name: "Hooked",
      prompt: "Summarise {{payload}}",
      method: "webhook",
      workspace: root,
      webhook: { authMode: "hmac" },
    },
    { defaultWorkspace: root },
  );
  assert.ok(input.webhook);
  assert.ok(input.webhook.secret.length >= 20);
  assert.ok(input.webhook.hmacSecret.length >= 20);
  assert.deepEqual(input.webhook.methods, ["POST"]);
  assert.equal(input.webhook.authMode, "hmac");
});

// ---- webhook auth, filtering, templating -----------------------------------

const webhookConfig = {
  secret: "abc",
  authMode: "secret" as const,
  signatureHeader: "X-Signature-256",
  hmacSecret: "top-secret",
  headerName: "X-Token",
  headerValue: "token-123",
  methods: ["POST" as const],
  eventHeader: "X-Event",
  filter: null,
  cooldownSeconds: 0,
  maxRunsPerHour: 0,
  idempotencyHeader: "Idempotency-Key",
  idempotencyWindowSeconds: 0,
  appendPayload: true,
};

function request(body: unknown, headers: Record<string, string> = {}) {
  const bodyText = JSON.stringify(body);
  return {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    query: { source: "test" },
    bodyText,
    body,
  };
}

test("webhook auth supports secret URLs, header tokens and HMAC signatures", () => {
  const body = { action: "opened" };
  assert.equal(verifyWebhookAuth(webhookConfig, request(body)).ok, true);

  const headerConfig = { ...webhookConfig, authMode: "header" as const };
  assert.equal(verifyWebhookAuth(headerConfig, request(body, { "X-Token": "token-123" })).ok, true);
  const badHeader = verifyWebhookAuth(headerConfig, request(body, { "X-Token": "nope" }));
  assert.equal(badHeader.ok, false);
  assert.equal(badHeader.ok === false && badHeader.status, 401);

  const hmacConfig = { ...webhookConfig, authMode: "hmac" as const };
  const signature = createHmac("sha256", "top-secret").update(JSON.stringify(body)).digest("hex");
  assert.equal(verifyWebhookAuth(hmacConfig, request(body, { "X-Signature-256": `sha256=${signature}` })).ok, true);
  assert.equal(verifyWebhookAuth(hmacConfig, request(body, { "X-Signature-256": "deadbeef" })).ok, false);
  assert.equal(verifyWebhookAuth(hmacConfig, request(body)).ok, false);
});

test("webhook filters read nested payload paths", () => {
  const payload = { action: "opened", issue: { labels: ["bug", "urgent"], project: { key: "OPS" } } };
  assert.equal(matchFilter({ path: "action", operator: "equals", value: "opened" }, payload), true);
  assert.equal(matchFilter({ path: "issue.labels", operator: "contains", value: "urgent" }, payload), true);
  assert.equal(matchFilter({ path: "issue.project.key", operator: "equals", value: "OPS" }, payload), true);
  assert.equal(matchFilter({ path: "issue.project", operator: "exists", value: "" }, payload), true);
  assert.equal(matchFilter({ path: "missing.field", operator: "exists", value: "" }, payload), false);
  assert.equal(matchFilter({ path: "action", operator: "starts_with", value: "open" }, payload), true);
  assert.equal(matchFilter({ path: "action", operator: "matches", value: "^open" }, payload), true);
  assert.equal(matchFilter(null, payload), true);
});

test("webhook prompts fill placeholders and append the payload by default", () => {
  const body = { issue: { title: "Login broken" }, action: "opened" };
  const rendered = renderWebhookPrompt(
    "Event {{event}} from {{header:X-Event}} via {{query:source}}: {{field:issue.title}}",
    { ...webhookConfig, filter: null },
    request(body, { "X-Event": "issues.opened" }),
  );
  assert.match(rendered, /Event issues\.opened from issues\.opened via test: Login broken/);
  assert.match(rendered, /\[Webhook event: issues\.opened \(POST\)\]/);
  assert.match(rendered, /"action": "opened"/);

  const withPayload = renderWebhookPrompt("Look at {{payload}}", webhookConfig, request(body));
  assert.match(withPayload, /Login broken/);
  assert.equal(withPayload.includes("[Webhook event:"), false);
});

// ---- store + runtime -------------------------------------------------------

test("the store persists a schedule and its run history", async () => {
  const created = await scheduleManager.create(
    {
      name: "Store check",
      description: "persists",
      prompt: "Say hello",
      method: "normal",
      workspace: root,
      trigger: { kind: "interval", every: 30, unit: "minutes", timezone: "UTC" },
    },
    root,
  );
  assert.ok(created.nextRunAt);
  const loaded = await scheduleStore.get(created.id);
  assert.equal(loaded?.name, "Store check");
  assert.equal(loaded?.trigger.every, 30);
  const updated = await scheduleManager.update(
    created.id,
    {
      name: "Store check 2",
      prompt: "Say hello again",
      method: "normal",
      workspace: root,
      trigger: { kind: "cron", expression: "*/5 * * * *", timezone: "UTC" },
    },
    root,
  );
  assert.equal(updated.name, "Store check 2");
  assert.equal(updated.trigger.expression, "*/5 * * * *");
  const copy = await scheduleManager.duplicate(created.id);
  assert.equal(copy.name, "Store check 2 (copy)");
  assert.equal(copy.enabled, false);
  assert.equal(await scheduleManager.remove(copy.id), true);
  assert.equal(await scheduleStore.get(copy.id), null);
});

test("running a schedule creates a chat and records the failure when no model is configured", async () => {
  const created = await scheduleManager.create(
    {
      name: "Manual run",
      prompt: "Do the thing",
      method: "normal",
      workspace: root,
      trigger: { kind: "interval", every: 1, unit: "hours", timezone: "UTC" },
    },
    root,
  );
  const run = await scheduleManager.runNow(created.id);
  assert.equal(run.trigger, "manual");
  assert.ok(run.sessionId);

  // The run finishes asynchronously: wait for the final status.
  let finished = await scheduleStore.lastRun(created.id);
  for (let attempt = 0; attempt < 100 && (!finished || finished.status === "running"); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    finished = await scheduleStore.lastRun(created.id);
  }
  assert.equal(finished?.status, "error");
  assert.match(finished?.error ?? "", /No model configured/);

  const session = await repo.getSession(run.sessionId!);
  assert.equal(session?.schedule_id, created.id);
  assert.equal(session?.status, "error");
  assert.equal(scheduleManager.activeRun(created.id), null);

  const { schedule, runs } = (await scheduleManager.get(created.id))!;
  assert.equal(schedule.lastStatus, "error");
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.trigger, "manual");
  assert.equal(await scheduleManager.stop(created.id), false);
});

test("the tick fires a due schedule once and advances its next run", async () => {
  const created = await scheduleManager.create(
    {
      name: "Due now",
      prompt: "Tick",
      method: "normal",
      workspace: root,
      trigger: { kind: "interval", every: 2, unit: "hours", timezone: "UTC" },
    },
    root,
  );
  const before = (await scheduleStore.get(created.id))!;
  await scheduleStore.update(created.id, { nextRunAt: Date.now() - 1000 });
  await scheduleManager.tick();

  const after = (await scheduleStore.get(created.id))!;
  assert.ok((after.nextRunAt ?? 0) > Date.now());

  let run = await scheduleStore.lastRun(created.id);
  for (let attempt = 0; attempt < 100 && (!run || run.status === "running"); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    run = await scheduleStore.lastRun(created.id);
  }
  assert.equal(run?.trigger, "schedule");
  assert.ok(run?.sessionId);

  const counted = (await scheduleStore.get(created.id))!;
  assert.equal(counted.runCount, before.runCount + 1);
});

test("a test event renders the prompt and runs through the webhook path", async () => {
  const created = await scheduleManager.create(
    {
      name: "Hook test",
      prompt: "Event {{event}} for {{field:automation}}",
      method: "webhook",
      workspace: root,
      webhook: { methods: ["POST"] },
    },
    root,
  );
  const run = await scheduleManager.testWebhook(created.id);
  assert.equal(run.trigger, "test");
  assert.ok(run.prompt.startsWith("Event test for Hook test"));
  assert.match(run.prompt, /\[Webhook event: test \(POST\)\]/);

  let finished = await scheduleStore.lastRun(created.id);
  for (let attempt = 0; attempt < 100 && (!finished || finished.status === "running"); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    finished = await scheduleStore.lastRun(created.id);
  }
  assert.equal(finished?.trigger, "test");
  assert.match(finished?.payload ?? "", /Test event from the Mistgram automation page/);

  const normal = await scheduleManager.create(
    { name: "Not a hook", prompt: "x", method: "normal", workspace: root, trigger: { kind: "daily", time: "09:00", timezone: "UTC" } },
    root,
  );
  await assert.rejects(() => scheduleManager.testWebhook(normal.id), /not a webhook/i);
});

test("a webhook schedule enforces its secret, filter, cooldown and idempotency", async () => {
  const created = await scheduleManager.create(
    {
      name: "Hook runtime",
      prompt: "Handle {{event}}: {{field:message}}",
      method: "webhook",
      workspace: root,
      webhook: {
        authMode: "secret",
        methods: ["POST"],
        cooldownSeconds: 60,
        idempotencyWindowSeconds: 300,
        filter: { path: "action", operator: "equals", value: "opened" },
      },
    },
    root,
  );
  const secret = created.webhook?.secret ?? "";
  assert.ok(secret);

  const wrongSecret = await scheduleManager.triggerWebhook(created.id, "nope", request({ action: "opened" }));
  assert.equal(wrongSecret.status, 401);

  const filtered = await scheduleManager.triggerWebhook(created.id, secret, request({ action: "closed" }));
  assert.equal(filtered.status, 202);
  assert.equal(filtered.body.skipped, "filter");

  const accepted = await scheduleManager.triggerWebhook(
    created.id,
    secret,
    request({ action: "opened", message: "hello" }, { "Idempotency-Key": "delivery-1" }),
  );
  assert.equal(accepted.status, 202);
  assert.ok(accepted.body.sessionId);

  const duplicate = await scheduleManager.triggerWebhook(
    created.id,
    secret,
    request({ action: "opened", message: "hello" }, { "Idempotency-Key": "delivery-1" }),
  );
  assert.equal(duplicate.status, 202);
  assert.equal(duplicate.body.duplicate, true);

  const cooled = await scheduleManager.triggerWebhook(created.id, secret, request({ action: "opened" }));
  assert.equal(cooled.status, 429);

  const runs = await scheduleStore.listRuns(created.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.trigger, "webhook");
  assert.match(runs[0]?.prompt ?? "", /Handle webhook: hello/);
});

test("rotating a webhook secret invalidates the old URL", async () => {
  const created = await scheduleManager.create(
    {
      name: "Rotate",
      prompt: "x",
      method: "webhook",
      workspace: root,
      webhook: { authMode: "secret" },
    },
    root,
  );
  const oldSecret = created.webhook?.secret ?? "";
  const rotated = await scheduleManager.rotateSecret(created.id);
  assert.notEqual(rotated.webhook?.secret, oldSecret);
  const denied = await scheduleManager.triggerWebhook(created.id, oldSecret, request({}));
  assert.equal(denied.status, 401);
});

test("zonedTimeToDate round-trips a wall clock", () => {
  const date = zonedTimeToDate({ year: 2026, month: 7, day: 4, hour: 18, minute: 45 }, "Europe/Berlin");
  const parts = zonedParts(date, "Europe/Berlin");
  assert.equal(parts.hour, 18);
  assert.equal(parts.minute, 45);
  assert.equal(date.toISOString(), "2026-07-04T16:45:00.000Z");
});
