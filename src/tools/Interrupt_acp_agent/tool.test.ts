import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolContext } from "../types.ts";

const root = await mkdtemp(join(tmpdir(), "mist-acp-interrupt-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const { acpAgentManager } = await import("../../acpclient/manager.ts");
const { saveAcpAgent } = await import("../../acpclient/store.ts");
const { sleep } = await import("../../util/async.ts");
const { interruptAcpAgentTool } = await import("./tool.ts");

const fakeAgent = fileURLToPath(new URL("../../acpclient/fixtures/fake-acp-agent.mjs", import.meta.url));

ensureDatadir();
await db.init();
await acpAgentManager.init();

after(async () => {
  await acpAgentManager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

const ctx: ToolContext = {
  workspace: root,
  sessionId: "acp-interrupt-test",
  signal: new AbortController().signal,
  model: {},
};

test("reports an unknown agent id", async () => {
  const result = (await interruptAcpAgentTool.execute(
    { acp_agent_id: "acp_nope", prompt: "stop" },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(result.isError, true);
  assert.match(result.output, /was not found/);
});

test("cancels the running task and returns the output of the new instruction", async () => {
  const record = await saveAcpAgent({ name: "Fake Agent", command: process.execPath, args: [fakeAgent] });
  await acpAgentManager.connect(record.id);

  const [started] = await acpAgentManager.call({
    items: [{ agentId: record.id, prompt: "INTERRUPT this task" }],
    waitForOutput: false,
    sessionId: ctx.sessionId,
    workspace: root,
  });
  await sleep(250);

  const result = (await interruptAcpAgentTool.execute(
    { acp_agent_id: record.id, prompt: "do the next thing" },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /status=done/);
  assert.match(result.output, /hello from fake agent/);

  const first = await acpAgentManager.snapshot(started.runId);
  assert.equal(first?.session.status, "aborted");
});
