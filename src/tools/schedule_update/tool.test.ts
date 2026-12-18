import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "../types.ts";

const root = await mkdtemp(join(tmpdir(), "mist-schedule-update-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const { scheduleManager } = await import("../../schedules/manager.ts");
const { scheduleStore } = await import("../../schedules/store.ts");
const { scheduleCreateTool } = await import("../schedule_create/tool.ts");
const { scheduleUpdateTool } = await import("./tool.ts");

ensureDatadir();
await db.init();

after(async () => {
  await scheduleManager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

const ctx: ToolContext = {
  workspace: root,
  sessionId: "schedule-update-test",
  signal: new AbortController().signal,
  model: {},
};

type CreateArgs = Parameters<typeof scheduleCreateTool.execute>[0];

async function createSchedule(overrides: Partial<CreateArgs> & Pick<CreateArgs, "cadence">): Promise<string> {
  const args = {
    schedule_name: "Test schedule",
    task_prompt: "Do the task.",
    timezone: "UTC",
    ...overrides,
  } as CreateArgs;
  const result = (await scheduleCreateTool.execute(args, ctx)) as { output: string; isError?: boolean };
  assert.equal(result.isError, undefined, result.output);
  return /schedule_id=([a-z0-9]+)/.exec(result.output)![1]!;
}

async function update(scheduleId: string, prompt: string) {
  return (await scheduleUpdateTool.execute({ schedule_id: scheduleId, prompt }, ctx)) as {
    output: string;
    isError?: boolean;
  };
}

function dateAfter(days: number): string {
  const date = new Date(Date.now() + days * 86_400_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

test("updates only the prompt and keeps the next run", async () => {
  const id = await createSchedule({ cadence: "daily", time: "09:00", task_prompt: "Old prompt." });
  const before = await scheduleStore.get(id);

  const result = await update(id, "New prompt.");
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /status=updated/);
  assert.match(result.output, /New prompt\./);

  const after = await scheduleStore.get(id);
  assert.equal(after?.prompt, "New prompt.");
  assert.equal(after?.nextRunAt, before?.nextRunAt);
  assert.deepEqual(after?.trigger, before?.trigger);
});

test("updates a one-time schedule whose wall clock has already passed", async () => {
  const id = await createSchedule({
    cadence: "one_time",
    date: dateAfter(2),
    time: "09:00",
  });
  const row = await scheduleStore.get(id);
  assert.ok(row);

  // Simulate a schedule that already fired: past wall clock, paused, no next run.
  await scheduleStore.update(id, {
    enabled: false,
    nextRunAt: null,
    trigger: { ...row.trigger, at: "2020-01-01T09:00" },
  });

  const result = await update(id, "Revised prompt.");
  assert.equal(result.isError, undefined, result.output);
  assert.equal((await scheduleStore.get(id))?.prompt, "Revised prompt.");
  assert.equal((await scheduleStore.get(id))?.nextRunAt, null);
});

test("rejects an empty prompt and an unknown id", async () => {
  const id = await createSchedule({ cadence: "daily", time: "09:00" });

  const empty = await update(id, "   ");
  assert.equal(empty.isError, true);
  assert.match(empty.output, /prompt is required/);

  const missing = await update("missing", "Hello.");
  assert.equal(missing.isError, true);
  assert.match(missing.output, /No schedule found with id/);
});
