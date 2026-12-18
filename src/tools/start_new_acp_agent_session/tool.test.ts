import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolContext } from "../types.ts";

const root = await mkdtemp(join(tmpdir(), "mist-acp-new-session-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const { acpAgentManager } = await import("../../acpclient/manager.ts");
const { getAcpSession, saveAcpAgent } = await import("../../acpclient/store.ts");
const { startNewAcpAgentSessionTool } = await import("./tool.ts");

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
  sessionId: "acp-new-session-test",
  signal: new AbortController().signal,
  model: {},
};

async function call(agentId: string) {
  const [result] = await acpAgentManager.call({
    items: [{ agentId, prompt: "ECHO-SESSION" }],
    waitForOutput: true,
    sessionId: ctx.sessionId,
    workspace: root,
  });
  return result;
}

test("reports an unknown agent id", async () => {
  const result = (await startNewAcpAgentSessionTool.execute({ acp_agent_id: "acp_nope" }, ctx)) as {
    output: string;
    isError?: boolean;
  };
  assert.equal(result.isError, true);
  assert.match(result.output, /was not found/);
});

test("drops the stored session so the next call starts a fresh conversation", async () => {
  const record = await saveAcpAgent({ name: "Fake Agent", command: process.execPath, args: [fakeAgent] });
  await acpAgentManager.connect(record.id);

  const first = await call(record.id);
  const stored = await getAcpSession(ctx.sessionId, record.id);
  assert.ok(stored);
  assert.match(first.output, new RegExp(`session=${stored.acpSessionId}`));

  const reset = (await startNewAcpAgentSessionTool.execute({ acp_agent_id: record.id }, ctx)) as {
    output: string;
    isError?: boolean;
  };
  assert.equal(reset.isError, undefined, reset.output);
  assert.match(reset.output, /status=reset/);
  assert.match(reset.output, /previous conversation/i);
  assert.equal(await getAcpSession(ctx.sessionId, record.id), null);

  const second = await call(record.id);
  assert.notEqual(second.output, first.output);
});

test("is safe when the chat has no session yet", async () => {
  const record = await saveAcpAgent({ name: "Fresh Agent", command: process.execPath, args: [fakeAgent] });
  const result = (await startNewAcpAgentSessionTool.execute({ acp_agent_id: record.id }, ctx)) as {
    output: string;
    isError?: boolean;
  };
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /no stored session/i);
});
