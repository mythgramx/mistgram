import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolContext } from "../types.ts";

const root = await mkdtemp(join(tmpdir(), "mist-acp-delete-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const { acpAgentManager } = await import("../../acpclient/manager.ts");
const { getAcpSession, listAcpAgents, saveAcpAgent } = await import("../../acpclient/store.ts");
const { deleteAcpAgentsTool } = await import("./tool.ts");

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
  sessionId: "acp-delete-test",
  signal: new AbortController().signal,
  model: {},
};

test("reports an unknown agent id", async () => {
  const result = (await deleteAcpAgentsTool.execute({ acp_agent_id: "acp_nope" }, ctx)) as {
    output: string;
    isError?: boolean;
  };
  assert.equal(result.isError, true);
  assert.match(result.output, /was not found/);
});

test("disconnects the agent and deletes its sessions and runs", async () => {
  const record = await saveAcpAgent({ name: "Fake Agent", command: process.execPath, args: [fakeAgent] });
  await acpAgentManager.connect(record.id);
  await acpAgentManager.call({
    items: [{ agentId: record.id, prompt: "say hello" }],
    waitForOutput: true,
    sessionId: ctx.sessionId,
    workspace: root,
  });
  assert.ok(await getAcpSession(ctx.sessionId, record.id));

  const result = (await deleteAcpAgentsTool.execute({ acp_agent_id: record.id }, ctx)) as {
    output: string;
    isError?: boolean;
  };
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /status=deleted/);
  assert.match(result.output, new RegExp(record.id));
  assert.equal((await listAcpAgents()).length, 0);
  assert.equal(await getAcpSession(ctx.sessionId, record.id), null);
  assert.equal((await acpAgentManager.listBySession(ctx.sessionId)).length, 0);
});
