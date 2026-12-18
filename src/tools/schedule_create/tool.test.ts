import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "../types.ts";

const root = await mkdtemp(join(tmpdir(), "mist-schedule-create-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const { scheduleManager } = await import("../../schedules/manager.ts");
const { scheduleStore } = await import("../../schedules/store.ts");
const { scheduleCreateTool } = await import("./tool.ts");

ensureDatadir();
await db.init();

after(async () => {
  await scheduleManager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

const ctx: ToolContext = {
  workspace: root,
  sessionId: "schedule-create-test",
  signal: new AbortController().signal,
  model: {},
};

type CreateArgs = Parameters<typeof scheduleCreateTool.execute>[0];

async function createSchedule(overrides: Partial<CreateArgs> & Pick<CreateArgs, "cadence">) {
  const args = {
    schedule_name: "Test schedule",
    task_prompt: "Do the task.",
    timezone: "UTC",
    ...overrides,
  } as CreateArgs;
  return (await scheduleCreateTool.execute(args, ctx)) as { output: string; isError?: boolean };
}

function idFrom(output: string): string {
  const id = /schedule_id=([a-z0-9]+)/.exec(output)?.[1];
  assert.ok(id, `no schedule_id in output:\n${output}`);
  return id;
}

function dateAfter(days: number): string {
  const date = new Date(Date.now() + days * 86_400_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

test("creates an active one-time schedule in the session workspace", async () => {
  const date = dateAfter(3);
  const result = await createSchedule({
    schedule_name: "One-off report",
    task_prompt: "Write the weekly report.",
    cadence: "one_time",
    date,
    time: "09:30",
  });

  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /status=created/);
  assert.match(result.output, /next_run=/);

  const schedule = await scheduleStore.get(idFrom(result.output));
  assert.ok(schedule);
  assert.equal(schedule.name, "One-off report");
  assert.equal(schedule.prompt, "Write the weekly report.");
  assert.equal(schedule.method, "normal");
  assert.equal(schedule.enabled, true);
  assert.equal(schedule.agent, null);
  assert.equal(schedule.workspace, root);
  assert.equal(schedule.trigger.kind, "once");
  assert.equal(schedule.trigger.at, `${date}T09:30`);
  assert.ok((schedule.nextRunAt ?? 0) > Date.now());
});

test("creates every recurring cadence with the right trigger", async () => {
  const interval = await createSchedule({
    schedule_name: "Interval",
    cadence: "every_x",
    interval: 2,
    interval_unit: "hours",
  });
  assert.equal(interval.isError, undefined, interval.output);
  const intervalRow = await scheduleStore.get(idFrom(interval.output));
  assert.equal(intervalRow?.trigger.kind, "interval");
  assert.equal(intervalRow?.trigger.every, 2);
  assert.equal(intervalRow?.trigger.unit, "hours");
  assert.ok(intervalRow?.nextRunAt);

  const daily = await createSchedule({ schedule_name: "Daily", cadence: "daily", time: "07:15" });
  assert.equal(daily.isError, undefined, daily.output);
  const dailyRow = await scheduleStore.get(idFrom(daily.output));
  assert.equal(dailyRow?.trigger.kind, "daily");
  assert.equal(dailyRow?.trigger.time, "07:15");
  assert.match(daily.output, /Daily at 07:15/);

  const weekly = await createSchedule({
    schedule_name: "Weekly",
    cadence: "weekly",
    time: "08:00",
    weekdays: ["monday", "friday"],
  });
  assert.equal(weekly.isError, undefined, weekly.output);
  const weeklyRow = await scheduleStore.get(idFrom(weekly.output));
  assert.equal(weeklyRow?.trigger.kind, "weekly");
  assert.deepEqual(weeklyRow?.trigger.weekdays, [1, 5]);
  assert.match(weekly.output, /Weekly on Mon, Fri at 08:00/);

  const monthly = await createSchedule({
    schedule_name: "Monthly",
    cadence: "monthly",
    time: "12:00",
    day_of_month: 15,
  });
  assert.equal(monthly.isError, undefined, monthly.output);
  const monthlyRow = await scheduleStore.get(idFrom(monthly.output));
  assert.equal(monthlyRow?.trigger.kind, "monthly");
  assert.equal(monthlyRow?.trigger.dayOfMonth, 15);

  const cron = await createSchedule({
    schedule_name: "Cron",
    cadence: "custom_cron",
    cron_expression: "*/15 * * * *",
  });
  assert.equal(cron.isError, undefined, cron.output);
  const cronRow = await scheduleStore.get(idFrom(cron.output));
  assert.equal(cronRow?.trigger.kind, "cron");
  assert.equal(cronRow?.trigger.expression, "*/15 * * * *");
  assert.ok(cronRow?.nextRunAt);
});

test("rejects a cadence with missing fields and says what to add", async () => {
  const once = await createSchedule({ cadence: "one_time" });
  assert.equal(once.isError, true);
  assert.match(once.output, /`date`/);

  const daily = await createSchedule({ cadence: "daily" });
  assert.equal(daily.isError, true);
  assert.match(daily.output, /`time`/);

  const weekly = await createSchedule({ cadence: "weekly", time: "09:00" });
  assert.equal(weekly.isError, true);
  assert.match(weekly.output, /weekdays/);

  const monthly = await createSchedule({ cadence: "monthly", time: "09:00" });
  assert.equal(monthly.isError, true);
  assert.match(monthly.output, /day_of_month/);

  const cron = await createSchedule({ cadence: "custom_cron" });
  assert.equal(cron.isError, true);
  assert.match(cron.output, /cron_expression/);

  const interval = await createSchedule({ cadence: "every_x", interval: 2 });
  assert.equal(interval.isError, true);
  assert.match(interval.output, /interval_unit/);
});

test("rejects invalid times, dates, timezones and cron expressions", async () => {
  const time = await createSchedule({ cadence: "daily", time: "25:00" });
  assert.equal(time.isError, true);
  assert.match(time.output, /not a valid time/);

  const timezone = await createSchedule({ cadence: "daily", time: "09:00", timezone: "Mars/Olympus" });
  assert.equal(timezone.isError, true);
  assert.match(timezone.output, /IANA timezone/);

  const past = await createSchedule({ cadence: "one_time", date: dateAfter(-3), time: "09:00" });
  assert.equal(past.isError, true);
  assert.match(past.output, /future/);

  const cron = await createSchedule({ cadence: "custom_cron", cron_expression: "0 25 * * *" });
  assert.equal(cron.isError, true);
  assert.match(cron.output, /between 0 and 23/);

  const bounds = await createSchedule({
    cadence: "daily",
    time: "09:00",
    start_date: dateAfter(5),
    end_date: dateAfter(2),
  });
  assert.equal(bounds.isError, true);
  assert.match(bounds.output, /after the start date/);
});

test("converts start and end dates to wall-clock bounds", async () => {
  const start = dateAfter(1);
  const end = dateAfter(10);
  const result = await createSchedule({
    cadence: "daily",
    time: "09:00",
    start_date: start,
    end_date: end,
  });
  assert.equal(result.isError, undefined, result.output);

  const schedule = await scheduleStore.get(idFrom(result.output));
  assert.equal(schedule?.trigger.startAt, `${start}T00:00`);
  assert.equal(schedule?.trigger.endAt, `${end}T23:59`);
  assert.match(result.output, /from /);
});

test("pads single-digit hours and dates", async () => {
  const date = dateAfter(4);
  const [year, month, day] = date.split("-");
  const unpadded = `${year}-${Number(month)}-${Number(day)}`;
  const result = await createSchedule({ cadence: "one_time", date: unpadded, time: "9:05" });
  assert.equal(result.isError, undefined, result.output);

  const schedule = await scheduleStore.get(idFrom(result.output));
  assert.equal(schedule?.trigger.at, `${date}T09:05`);
});
