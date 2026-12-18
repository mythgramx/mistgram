import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "../types.ts";

const root = await mkdtemp(join(tmpdir(), "mist-schedule-delete-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const { scheduleManager } = await import("../../schedules/manager.ts");
const { scheduleStore } = await import("../../schedules/store.ts");
const { scheduleCreateTool } = await import("../schedule_create/tool.ts");
const { scheduleListTool } = await import("../schedule_list/tool.ts");
const { scheduleDeleteTool } = await import("./tool.ts");

ensureDatadir();
await db.init();

after(async () => {
  await scheduleManager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

const ctx: ToolContext = {
  workspace: root,
  sessionId: "schedule-delete-test",
  signal: new AbortController().signal,
  model: {},
};

test("deletes a schedule and stops it from firing", async () => {
  const created = (await scheduleCreateTool.execute(
    {
      schedule_name: "Temporary",
      task_prompt: "Temporary task.",
      cadence: "daily",
      time: "09:00",
      timezone: "UTC",
    },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(created.isError, undefined, created.output);
  const id = /schedule_id=([a-z0-9]+)/.exec(created.output)![1]!;

  const result = (await scheduleDeleteTool.execute({ schedule_id: id }, ctx)) as {
    output: string;
    isError?: boolean;
  };
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /status=deleted/);
  assert.match(result.output, /name=Temporary/);
  assert.equal(await scheduleStore.get(id), null);

  const listed = (await scheduleListTool.execute({ status: "all" }, ctx)) as {
    output: string;
    isError?: boolean;
  };
  assert.match(listed.output, /No schedules yet/);
});

test("explains an unknown schedule id", async () => {
  const result = (await scheduleDeleteTool.execute({ schedule_id: "missing" }, ctx)) as {
    output: string;
    isError?: boolean;
  };
  assert.equal(result.isError, true);
  assert.match(result.output, /No schedule found with id/);
});
