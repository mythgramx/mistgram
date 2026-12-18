import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = await mkdtemp(join(tmpdir(), "mist-acpclient-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../datadir/index.ts");
const { db } = await import("../db/index.ts");
const { acpAgentManager } = await import("./manager.ts");
const { getAcpAgent, getAcpSession, saveAcpAgent } = await import("./store.ts");
const { ACP_PRESETS } = await import("./presets.ts");
const { sleep } = await import("../util/async.ts");

const fakeAgent = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url));

before(async () => {
  ensureDatadir();
  await db.init();
  await acpAgentManager.init();
});

after(async () => {
  await acpAgentManager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

async function connectFake(name: string) {
  const record = await saveAcpAgent({ name, command: process.execPath, args: [fakeAgent] });
  await acpAgentManager.connect(record.id);
  return record;
}

test("preset catalog ships at least ten agents with a command, website and logo", () => {
  assert.ok(ACP_PRESETS.length >= 10, `expected 10+ presets, got ${ACP_PRESETS.length}`);
  for (const preset of ACP_PRESETS) {
    assert.ok(preset.id && preset.name && preset.description, `incomplete preset ${preset.id}`);
    assert.ok(preset.command.trim().length > 0, `missing command for ${preset.id}`);
    assert.ok(preset.website.startsWith("https://"), `bad website for ${preset.id}`);
    assert.ok(preset.logoUrl.startsWith("https://"), `bad logo for ${preset.id}`);
  }
  const ids = new Set(ACP_PRESETS.map((preset) => preset.id));
  assert.equal(ids.size, ACP_PRESETS.length, "preset ids must be unique");
});

test("connects to a real child process and reports its version", async () => {
  const record = await connectFake("Fake Agent");
  const view = (await acpAgentManager.list()).find((agent) => agent.id === record.id);
  assert.ok(view);
  assert.equal(view.connected, true);
  assert.equal(view.status, "connected");
  assert.equal(view.agentVersion, "0.1.0");
  assert.equal(view.protocolVersion, 1);
});

test("a foreground call streams reasoning, text and finishes the run", async () => {
  const record = await connectFake("Fake Agent Stream");
  const results = await acpAgentManager.call({
    items: [{ agentId: record.id, prompt: "say hello" }],
    waitForOutput: true,
    sessionId: "chat-stream",
    workspace: root,
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].status, "done");
  assert.match(results[0].output, /hello from fake agent/);

  const snapshot = await acpAgentManager.snapshot(results[0].runId);
  assert.ok(snapshot);
  assert.equal(snapshot.session.status, "idle");
  const assistant = snapshot.messages.find((message) => message.role === "assistant");
  assert.ok(assistant);
  assert.equal(assistant.reasoning, "considering");
  assert.equal(assistant.text, "hello from fake agent");
  assert.equal(assistant.done, true);
});

test("answers session/request_permission and renders the tool result", async () => {
  const record = await connectFake("Fake Agent Permission");
  const [result] = await acpAgentManager.call({
    items: [{ agentId: record.id, prompt: "PERMISSION please" }],
    waitForOutput: true,
    sessionId: "chat-permission",
    workspace: root,
  });
  assert.equal(result.status, "done");
  const snapshot = await acpAgentManager.snapshot(result.runId);
  const assistant = snapshot!.messages.find((message) => message.role === "assistant");
  const tool = assistant?.toolCalls?.[0];
  assert.ok(tool);
  assert.equal(tool.name, "Run the test suite");
  assert.equal(tool.status, "done");
  assert.match(tool.output ?? "", /approved via allow-once/);
  assert.equal(assistant?.text, "tests finished");
});

test("reuses one ACP session per chat and starts a new one on demand", async () => {
  const record = await connectFake("Fake Agent Sessions");
  const call = () =>
    acpAgentManager.call({
      items: [{ agentId: record.id, prompt: "ECHO-SESSION" }],
      waitForOutput: true,
      sessionId: "chat-sessions",
      workspace: root,
    });

  const first = await call();
  const stored = await getAcpSession("chat-sessions", record.id);
  assert.ok(stored);
  assert.match(first[0].output, new RegExp(`session=${stored.acpSessionId}`));

  const second = await call();
  assert.equal(second[0].output, first[0].output, "the same chat must keep its ACP session");

  assert.equal(await acpAgentManager.resetSession("chat-sessions", record.id), true);
  const third = await call();
  assert.notEqual(third[0].output, first[0].output, "a reset must start a fresh ACP session");
});

test("interrupt cancels the running turn and sends the new instruction", async () => {
  const record = await connectFake("Fake Agent Interrupt");
  const pending = acpAgentManager.call({
    items: [{ agentId: record.id, prompt: "INTERRUPT this task" }],
    waitForOutput: true,
    sessionId: "chat-interrupt",
    workspace: root,
  });
  await sleep(250);
  const interrupted = await acpAgentManager.interrupt({
    sessionId: "chat-interrupt",
    agentId: record.id,
    prompt: "do the next thing",
    workspace: root,
  });
  assert.equal(interrupted.status, "done");
  assert.match(interrupted.output, /hello from fake agent/);

  const [first] = await pending;
  assert.match(first.output, /working on it/);
  const firstRun = await acpAgentManager.snapshot(first.runId);
  assert.equal(firstRun?.session.status, "aborted");
});

test("background runs return immediately and write their output file", async () => {
  const record = await connectFake("Fake Agent Background");
  const [started] = await acpAgentManager.call({
    items: [{ agentId: record.id, prompt: "write it later" }],
    waitForOutput: false,
    sessionId: "chat-background",
    workspace: root,
  });
  assert.equal(started.status, "started");
  assert.ok(started.outputPath);

  let summary = (await acpAgentManager.listBySession("chat-background"))[0];
  for (let i = 0; i < 40 && summary.status === "running"; i += 1) {
    await sleep(50);
    summary = (await acpAgentManager.listBySession("chat-background"))[0];
  }
  assert.equal(summary.status, "idle");
  const file = await readFile(started.outputPath!, "utf8");
  assert.match(file, /hello from fake agent/);
  assert.match(file, /write it later/);
});

test("abort marks a running turn as aborted", async () => {
  const record = await connectFake("Fake Agent Abort");
  const [started] = await acpAgentManager.call({
    items: [{ agentId: record.id, prompt: "INTERRUPT and wait" }],
    waitForOutput: false,
    sessionId: "chat-abort",
    workspace: root,
  });
  await sleep(200);
  assert.equal(await acpAgentManager.abort(started.runId), true);
  const snapshot = await acpAgentManager.snapshot(started.runId);
  assert.equal(snapshot?.session.status, "aborted");
});

test("a failing prompt is reported as an error run", async () => {
  const record = await connectFake("Fake Agent Failure");
  const [result] = await acpAgentManager.call({
    items: [{ agentId: record.id, prompt: "FAIL now" }],
    waitForOutput: true,
    sessionId: "chat-failure",
    workspace: root,
  });
  assert.equal(result.status, "error");
  assert.match(result.output, /the fake provider exploded/);
  const snapshot = await acpAgentManager.snapshot(result.runId);
  assert.equal(snapshot?.session.status, "error");
});

test("removing an agent stops its process and deletes its sessions and runs", async () => {
  const record = await connectFake("Fake Agent Removal");
  await acpAgentManager.call({
    items: [{ agentId: record.id, prompt: "say hello" }],
    waitForOutput: true,
    sessionId: "chat-removal",
    workspace: root,
  });
  assert.ok(await getAcpSession("chat-removal", record.id));

  await acpAgentManager.remove(record.id);
  assert.equal(await getAcpAgent(record.id), null);
  assert.equal(await getAcpSession("chat-removal", record.id), null);
  assert.equal((await acpAgentManager.listBySession("chat-removal")).length, 0);
  assert.equal((await acpAgentManager.list()).some((agent) => agent.id === record.id), false);
});

test("an unknown agent id fails with an actionable message", async () => {
  await assert.rejects(
    acpAgentManager.call({
      items: [{ agentId: "acp_missing", prompt: "hello" }],
      waitForOutput: true,
      sessionId: "chat-missing",
      workspace: root,
    }),
    /was not found/,
  );
});
