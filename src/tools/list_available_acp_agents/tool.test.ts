import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolContext } from "../types.ts";

const root = await mkdtemp(join(tmpdir(), "mist-acp-list-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const { acpAgentManager } = await import("../../acpclient/manager.ts");
const { saveAcpAgent } = await import("../../acpclient/store.ts");
const { listAvailableAcpAgentsTool } = await import("./tool.ts");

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
  sessionId: "acp-list-test",
  signal: new AbortController().signal,
  model: {},
};

async function list() {
  return (await listAvailableAcpAgentsTool.execute({}, ctx)) as { output: string; isError?: boolean };
}

test("explains how to add an agent when none is configured", async () => {
  const result = await list();
  assert.equal(result.isError, undefined);
  assert.match(result.output, /No ACP agents are configured/);
  assert.match(result.output, /Settings → ACP Agents/);
});

test("lists connected agents with id, name, status and command", async () => {
  const record = await saveAcpAgent({ name: "Fake Agent", command: process.execPath, args: [fakeAgent] });
  await acpAgentManager.connect(record.id);

  const result = await list();
  assert.equal(result.isError, undefined);
  assert.match(result.output, new RegExp(`id=${record.id}`));
  assert.match(result.output, /name=Fake Agent/);
  assert.match(result.output, /status=connected/);
  assert.match(result.output, /available=yes/);
  assert.match(result.output, new RegExp(`command=${process.execPath}`));
  assert.match(result.output, /version=0\.1\.0/);
});

test("lists a stored but disconnected agent as unavailable", async () => {
  const record = await saveAcpAgent({ name: "Offline Agent", command: "definitely-not-installed" });
  const result = await list();
  assert.equal(result.isError, undefined);
  assert.match(result.output, new RegExp(`id=${record.id}`));
  assert.match(result.output, /status=disconnected/);
  assert.match(result.output, /available=no/);
});
