import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "../types.ts";

const root = await mkdtemp(join(tmpdir(), "mist-schedule-control-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const { scheduleManager } = await import("../../schedules/manager.ts");
const { scheduleStore } = await import("../../schedules/store.ts");
const { scheduleCreateTool } = await import("../schedule_create/tool.ts");
const { scheduleControlTool } = await import("./tool.ts");

ensureDatadir();
await db.init();

after(async () => {
  await scheduleManager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

const ctx: ToolContext = {
  workspace: root,
  sessionId: "schedule-control-test",
  signal: new AbortController().signal,
  model: {},
};

async function control(scheduleId: string, action: "on" | "off") {
  return (await scheduleControlTool.execute({ schedule_id: scheduleId, action }, ctx)) as {
    output: string;
    isError?: boolean;
  };
}

test("pauses and resumes a schedule", async () => {
  const created = (await scheduleCreateTool.execute(
    {
      schedule_name: "Morning report",
      task_prompt: "Write the morning report.",
      cadence: "daily",
      time: "09:00",
      timezone: "UTC",
    },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(created.isError, undefined, created.output);
  const id = /schedule_id=([a-z0-9]+)/.exec(created.output)![1]!;

  const off = await control(id, "off");
  assert.equal(off.isError, undefined, off.output);
  assert.match(off.output, /status=paused/);
  assert.match(off.output, /enabled=false/);
  assert.match(off.output, /next_run=not scheduled/);
  const paused = await scheduleStore.get(id);
  assert.equal(paused?.enabled, false);
  assert.equal(paused?.nextRunAt, null);

  const on = await control(id, "on");
  assert.equal(on.isError, undefined, on.output);
  assert.match(on.output, /status=resumed/);
  assert.match(on.output, /enabled=true/);
  const active = await scheduleStore.get(id);
  assert.equal(active?.enabled, true);
  assert.ok((active?.nextRunAt ?? 0) > Date.now());
});

test("explains an unknown schedule id", async () => {
  const result = await control("missing", "off");
  assert.equal(result.isError, true);
  assert.match(result.output, /Automation not found/);
});
