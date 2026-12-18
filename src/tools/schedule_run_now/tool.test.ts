import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "../types.ts";

const root = await mkdtemp(join(tmpdir(), "mist-schedule-run-now-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const { scheduleManager } = await import("../../schedules/manager.ts");
const { scheduleStore } = await import("../../schedules/store.ts");
const { manager: sessionManager } = await import("../../session/manager.ts");
const { scheduleCreateTool } = await import("../schedule_create/tool.ts");
const { scheduleRunNowTool } = await import("./tool.ts");

ensureDatadir();
await db.init();

after(async () => {
  await scheduleManager.shutdown();
  await sessionManager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

const ctx: ToolContext = {
  workspace: root,
  sessionId: "schedule-run-now-test",
  signal: new AbortController().signal,
  model: {},
};

async function runNow(scheduleId: string) {
  return (await scheduleRunNowTool.execute({ schedule_id: scheduleId }, ctx)) as {
    output: string;
    isError?: boolean;
  };
}

test("starts a manual run and returns immediately", async () => {
  const created = (await scheduleCreateTool.execute(
    {
      schedule_name: "Manual run",
      task_prompt: "Do the manual task.",
      cadence: "daily",
      time: "09:00",
      timezone: "UTC",
    },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(created.isError, undefined, created.output);
  const id = /schedule_id=([a-z0-9]+)/.exec(created.output)![1]!;

  const result = await runNow(id);
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /status=started/);
  assert.match(result.output, /run_id=/);
  assert.match(result.output, /session_id=/);
  assert.match(result.output, /trigger=manual/);
  assert.match(result.output, /Do not wait/);

  const runs = await scheduleStore.listRuns(id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]?.trigger, "manual");
  assert.ok(runs[0]?.sessionId);
  // Without a configured model the run ends at once, so the schedule is free to start again.
  assert.equal(scheduleManager.activeRun(id), null);
});

test("explains an unknown schedule id", async () => {
  const result = await runNow("missing");
  assert.equal(result.isError, true);
  assert.match(result.output, /Automation not found/);
});
