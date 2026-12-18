import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolContext } from "../types.ts";

const root = await mkdtemp(join(tmpdir(), "mist-acp-connect-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const { acpAgentManager } = await import("../../acpclient/manager.ts");
const { listAcpAgents } = await import("../../acpclient/store.ts");
const { connectAcpAgentsTool } = await import("./tool.ts");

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
  sessionId: "acp-connect-test",
  signal: new AbortController().signal,
  model: {},
};

test("rejects a command that carries its own arguments", async () => {
  const result = (await connectAcpAgentsTool.execute(
    { acp_agent_name: "Bad", acp_agent_command: "npx -y @zed-industries/claude-code-acp", acp_agent_args: [] },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(result.isError, true);
  assert.match(result.output, /acp_agent_args/);
  assert.equal((await listAcpAgents()).length, 0);
});

test("connects a real ACP agent process and returns its id", async () => {
  const result = (await connectAcpAgentsTool.execute(
    { acp_agent_name: "Fake Agent", acp_agent_command: process.execPath, acp_agent_args: [fakeAgent] },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /status=connected/);
  assert.match(result.output, /acp_agent_id=acp_/);
  assert.match(result.output, /protocol=v1/);

  const agents = await acpAgentManager.list();
  assert.equal(agents.length, 1);
  assert.equal(agents[0].name, "Fake Agent");
  assert.equal(agents[0].connected, true);
});

test("connecting the same name again updates the launch settings instead of duplicating", async () => {
  const first = (await listAcpAgents())[0];
  const result = (await connectAcpAgentsTool.execute(
    { acp_agent_name: "Fake Agent", acp_agent_command: process.execPath, acp_agent_args: [fakeAgent] },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(result.isError, undefined, result.output);
  const agents = await listAcpAgents();
  assert.equal(agents.length, 1);
  assert.equal(agents[0].id, first.id);
});

test("reports a missing executable instead of throwing", async () => {
  const result = (await connectAcpAgentsTool.execute(
    { acp_agent_name: "Missing", acp_agent_command: "mistgram-agent-that-does-not-exist", acp_agent_args: [] },
    ctx,
  )) as { output: string; isError?: boolean };
  assert.equal(result.isError, true);
  assert.match(result.output, /Could not connect/);
  assert.match(result.output, /install/i);
});
