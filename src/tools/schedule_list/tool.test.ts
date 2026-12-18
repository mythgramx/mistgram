import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "../types.ts";

const root = await mkdtemp(join(tmpdir(), "mist-schedule-list-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const { scheduleManager } = await import("../../schedules/manager.ts");
const { scheduleCreateTool } = await import("../schedule_create/tool.ts");
const { scheduleListTool } = await import("./tool.ts");

ensureDatadir();
await db.init();

after(async () => {
  await scheduleManager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

const ctx: ToolContext = {
  workspace: root,
  sessionId: "schedule-list-test",
  signal: new AbortController().signal,
  model: {},
};

async function create(name: string, time: string): Promise<string> {
  const result = (await scheduleCreateTool.execute(
    { schedule_name: name, task_prompt: `${name} task.`, cadence: "daily", time, timezone: "UTC" },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(result.isError, undefined, result.output);
  return /schedule_id=([a-z0-9]+)/.exec(result.output)![1]!;
}

async function list(status?: "active" | "paused" | "all") {
  return (await scheduleListTool.execute(status ? { status } : {}, ctx)) as {
    output: string;
    isError?: boolean;
  };
}

test("reports when no schedules exist", async () => {
  const result = await list("all");
  assert.equal(result.isError, undefined);
  assert.match(result.output, /No schedules yet/);
});

test("lists active and paused schedules and filters by status", async () => {
  const activeId = await create("Morning report", "09:00");
  const pausedId = await create("Evening report", "18:00");
  await scheduleManager.setEnabled(pausedId, false);

  const all = await list();
  assert.equal(all.isError, undefined, all.output);
  assert.match(all.output, /Schedules \(1 active, 1 paused\)/);
  assert.match(all.output, new RegExp(activeId));
  assert.match(all.output, new RegExp(pausedId));
  assert.match(all.output, /\[active\]/);
  assert.match(all.output, /\[paused\]/);
  assert.match(all.output, /Daily at 09:00/);
  assert.match(all.output, /next: .* · last: never/);

  const active = await list("active");
  assert.match(active.output, /Active schedules \(1\)/);
  assert.match(active.output, new RegExp(activeId));
  assert.doesNotMatch(active.output, new RegExp(pausedId));

  const paused = await list("paused");
  assert.match(paused.output, /Paused schedules \(1\)/);
  assert.match(paused.output, new RegExp(pausedId));
  assert.doesNotMatch(paused.output, new RegExp(activeId));
});
