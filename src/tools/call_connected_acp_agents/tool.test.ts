import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolContext } from "../types.ts";

const root = await mkdtemp(join(tmpdir(), "mist-acp-call-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const { acpAgentManager } = await import("../../acpclient/manager.ts");
const { saveAcpAgent } = await import("../../acpclient/store.ts");
const { sleep } = await import("../../util/async.ts");
const { callConnectedAcpAgentsTool } = await import("./tool.ts");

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
  sessionId: "acp-call-test",
  signal: new AbortController().signal,
  model: {},
};

let agentId = "";

async function agent(name: string): Promise<string> {
  const record = await saveAcpAgent({ name, command: process.execPath, args: [fakeAgent] });
  await acpAgentManager.connect(record.id);
  return record.id;
}

test("refuses an unknown agent id and names the connected agents", async () => {
  agentId = await agent("Fake Agent");
  const result = (await callConnectedAcpAgentsTool.execute(
    { agents: [{ acp_agent_id: "acp_nope", prompt: "hello" }], wait_for_output: true },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(result.isError, true);
  assert.match(result.output, /Unknown ACP agent id: acp_nope/);
  assert.match(result.output, new RegExp(agentId));
});

test("waits for the agent and returns its final output", async () => {
  const result = (await callConnectedAcpAgentsTool.execute(
    { agents: [{ acp_agent_id: agentId, prompt: "say hello" }], wait_for_output: true },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /agent=Fake Agent/);
  assert.match(result.output, /status=done/);
  assert.match(result.output, /run_id=run_/);
  assert.match(result.output, /hello from fake agent/);
});

test("runs two agents concurrently in one call", async () => {
  const second = await agent("Second Agent");
  const result = (await callConnectedAcpAgentsTool.execute(
    {
      agents: [
        { acp_agent_id: agentId, prompt: "first task" },
        { acp_agent_id: second, prompt: "second task" },
      ],
      wait_for_output: true,
    },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /agent=Fake Agent/);
  assert.match(result.output, /agent=Second Agent/);
  assert.equal(result.output.match(/status=done/g)?.length, 2);
});

test("returns immediately in the background and points at the output file", async () => {
  const result = (await callConnectedAcpAgentsTool.execute(
    { agents: [{ acp_agent_id: agentId, prompt: "work in the background" }], wait_for_output: false },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /status=started/);
  const path = /output=(\S+\.md)/.exec(result.output)![1]!;
  assert.ok(path.startsWith(root));

  let summary = (await acpAgentManager.listBySession(ctx.sessionId))[0];
  for (let i = 0; i < 40 && summary.status === "running"; i += 1) {
    await sleep(50);
    summary = (await acpAgentManager.listBySession(ctx.sessionId))[0];
  }
  const file = await readFile(path, "utf8");
  assert.match(file, /work in the background/);
  assert.match(file, /hello from fake agent/);
});

test("reports an agent failure as a tool error", async () => {
  const result = (await callConnectedAcpAgentsTool.execute(
    { agents: [{ acp_agent_id: agentId, prompt: "FAIL now" }], wait_for_output: true },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /status=error/);
  assert.match(result.output, /the fake provider exploded/);
});
