import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "../types.ts";

const root = await mkdtemp(join(tmpdir(), "mist-schedule-get-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const { scheduleManager } = await import("../../schedules/manager.ts");
const { scheduleCreateTool } = await import("../schedule_create/tool.ts");
const { scheduleGetTool } = await import("./tool.ts");

ensureDatadir();
await db.init();

after(async () => {
  await scheduleManager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

const ctx: ToolContext = {
  workspace: root,
  sessionId: "schedule-get-test",
  signal: new AbortController().signal,
  model: {},
};

test("returns the full schedule, prompt and run history", async () => {
  const created = (await scheduleCreateTool.execute(
    {
      schedule_name: "Inbox digest",
      task_prompt: "Summarize the inbox.",
      cadence: "daily",
      time: "09:00",
      timezone: "UTC",
    },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(created.isError, undefined, created.output);
  const id = /schedule_id=([a-z0-9]+)/.exec(created.output)![1]!;

  const result = (await scheduleGetTool.execute({ schedule_id: id }, ctx)) as {
    output: string;
    isError?: boolean;
  };
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, new RegExp(`schedule_id=${id}`));
  assert.match(result.output, /name=Inbox digest/);
  assert.match(result.output, /status=active/);
  assert.match(result.output, /method=normal/);
  assert.match(result.output, /when=Daily at 09:00/);
  assert.match(result.output, /timezone=UTC/);
  assert.match(result.output, /next_run=/);
  assert.match(result.output, /last_run=never/);
  assert.match(result.output, /last_status=never run/);
  assert.match(result.output, /runs=0/);
  assert.match(result.output, /agent=default/);
  assert.ok(result.output.includes(`workspace=${root}`));
  assert.match(result.output, /max_runtime_minutes=60/);
  assert.match(result.output, /prompt:\nSummarize the inbox\./);
  assert.match(result.output, /recent runs: none yet/);
});

test("explains an unknown schedule id", async () => {
  const result = (await scheduleGetTool.execute({ schedule_id: "missing" }, ctx)) as {
    output: string;
    isError?: boolean;
  };
  assert.equal(result.isError, true);
  assert.match(result.output, /No schedule found with id/);
});
