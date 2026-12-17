import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-memory-agent-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir, datadir } = await import("../../datadir/index.ts");
ensureDatadir();
const { db } = await import("../../db/index.ts");
await db.init();
const { repo } = await import("../../db/repo.ts");
const { ensureMemoryStore, listMemories } = await import("../index.ts");
await ensureMemoryStore();
const { manager: sessionManager } = await import("../../session/manager.ts");
const { memoryAgentManager, shouldRunScheduledPass } = await import("./manager.ts");
const { buildMemoryAgentPrompt, guardWrite, MEMORY_AGENT_TOOLS } = await import("./agent.ts");

type Chunk = Record<string, unknown>;

function sse(res: import("node:http").ServerResponse, chunks: Chunk[]) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

function toolCallChunk(calls: { id: string; name: string; args: unknown }[]): Chunk {
  return {
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: calls.map((call, index) => ({
            index,
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          })),
        },
        finish_reason: null,
      },
    ],
  };
}

let provider: Server;
let baseUrl = "";
const requests: { messages?: { role: string; content?: unknown }[]; tools?: { function?: { name?: string } }[] }[] = [];

before(async () => {
  provider = createServer((req, res) => {
    if (req.url?.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "mock-model" }] }));
      return;
    }
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const payload = JSON.parse(body || "{}") as (typeof requests)[number];
      requests.push(payload);
      const hasToolResult = (payload.messages ?? []).some((message) => message.role === "tool");
      if (!hasToolResult) {
        sse(res, [
          toolCallChunk([
            { id: "call_outside", name: "file_write", args: { file_path: join(root, "outside.txt"), content: "nope" } },
            {
              id: "call_memory",
              name: "file_write",
              args: {
                file_path: join(datadir.memory, "MEMORY.md"),
                content: "# Memory\n\n- The parser keeps a two-space indent.\n",
              },
            },
          ]),
        ]);
        return;
      }
      sse(res, [
        { choices: [{ index: 0, delta: { content: "Updated MEMORY.md with the parser detail." }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      ]);
    });
  });
  await new Promise<void>((done) => provider.listen(0, "127.0.0.1", () => done()));
  const address = provider.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/v1`;

  await repo.upsertProvider({ id: "mock", name: "Mock", baseUrl, apiKey: "test", isCustom: true });
  await repo.replaceModels("mock", [
    {
      id: "mock-model",
      name: "Mock",
      contextWindow: 32000,
      maxOutput: 1024,
      vision: false,
      reasoning: false,
      tools: true,
      source: "manual",
    },
  ]);
  await repo.setSetting("default_provider", "mock");
  await repo.setSetting("default_model", "mock-model");
  await repo.setSetting("default_workspace", root);
  await repo.setSetting("reasoning_effort", "default");
  await repo.setSetting("memory_agent_enabled", true);
  await repo.setSetting("memory_agent_interval_minutes", 15);
  await memoryAgentManager.init();
});

after(async () => {
  await memoryAgentManager.shutdown();
  await sessionManager.shutdown();
  await db.close();
  await new Promise<void>((done) => provider.close(() => done()));
  await rm(root, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 10_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await sleep(25);
  }
}

test("a scheduled pass runs only when the user sent something since the last pass", () => {
  assert.equal(shouldRunScheduledPass({ lastUserInputAt: null, lastRunAt: null }), false);
  assert.equal(shouldRunScheduledPass({ lastUserInputAt: 10, lastRunAt: null }), true);
  assert.equal(shouldRunScheduledPass({ lastUserInputAt: 10, lastRunAt: 10 }), false);
  assert.equal(shouldRunScheduledPass({ lastUserInputAt: 11, lastRunAt: 10 }), true);
});

test("the memory prompt targets the memory directory", async () => {
  const prompt = await buildMemoryAgentPrompt(root, datadir.memory);
  assert.ok(prompt.includes(datadir.memory));
  assert.ok(prompt.includes(root));
  assert.ok(!prompt.includes("${memoryDir}"));
});

test("writes outside the memory directory are refused", () => {
  const outside = guardWrite({ id: "1", name: "file_write", args: JSON.stringify({ file_path: join(root, "x.txt"), content: "x" }) }, datadir.memory);
  assert.match(outside ?? "", /Refused/);
  const inside = guardWrite(
    { id: "2", name: "file_write", args: JSON.stringify({ file_path: join(datadir.memory, "MEMORY.md"), content: "x" }) },
    datadir.memory,
  );
  assert.equal(inside, null);
  const patch = guardWrite(
    {
      id: "3",
      name: "apply_patch",
      args: JSON.stringify({ input: "*** Begin Patch\n*** Add File: /etc/evil\n+x\n*** End Patch" }),
    },
    datadir.memory,
  );
  assert.match(patch ?? "", /Refused/);
  assert.equal(guardWrite({ id: "4", name: "file_read", args: "{}" }, datadir.memory), null);
});

test("a user message arms the idle timer and a new message resets it", async () => {
  const session = await sessionManager.create({ workspace: root });
  const before = Date.now();
  await memoryAgentManager.noteUserInput(session.id);
  let status = await memoryAgentManager.status(session.id);
  assert.equal(status.enabled, true);
  assert.equal(status.armed, true);
  assert.equal(status.intervalMinutes, 15);
  assert.ok(status.nextRunAt != null && status.nextRunAt >= before + 15 * 60_000 - 2_000);
  const firstNext = status.nextRunAt!;

  await sleep(30);
  await memoryAgentManager.noteUserInput(session.id);
  status = await memoryAgentManager.status(session.id);
  assert.ok(status.nextRunAt != null && status.nextRunAt > firstNext);

  // Changing the interval re-arms from the last user input.
  await repo.setSetting("memory_agent_interval_minutes", 30);
  await memoryAgentManager.refreshSettings();
  status = await memoryAgentManager.status(session.id);
  assert.equal(status.intervalMinutes, 30);
  assert.ok(status.nextRunAt != null && status.nextRunAt >= (status.lastUserInputAt ?? 0) + 30 * 60_000 - 2_000);

  // Turning the agent off drops the timer, and new messages do not arm it.
  await repo.setSetting("memory_agent_enabled", false);
  await memoryAgentManager.refreshSettings();
  status = await memoryAgentManager.status(session.id);
  assert.equal(status.enabled, false);
  assert.equal(status.armed, false);
  await memoryAgentManager.noteUserInput(session.id);
  status = await memoryAgentManager.status(session.id);
  assert.equal(status.armed, false);

  await repo.setSetting("memory_agent_enabled", true);
  await repo.setSetting("memory_agent_interval_minutes", 15);
  await memoryAgentManager.refreshSettings();

  // A deleted chat loses its schedule.
  await memoryAgentManager.noteUserInput(session.id);
  await memoryAgentManager.forget(session.id);
  status = await memoryAgentManager.status(session.id);
  assert.equal(status.armed, false);
  assert.equal(status.nextRunAt, null);
});

test("a memory run streams the whole main context, guards writes and persists to SQLite", async () => {
  const session = await sessionManager.create({ workspace: root });
  const userText = "Fix the parser indentation.";
  const assistantText = "I changed the tokenizer to keep two spaces.";
  session.pushUserMessage(userText);
  session.conversation.push({ role: "assistant", content: assistantText });
  await sessionManager.flushSession(session, true);

  const run = await memoryAgentManager.runForSession(session.id, "manual");
  assert.ok(run, "a run should be created");
  await waitFor(() => !run!.running, "the memory run to finish");

  assert.equal(run!.status, "idle");
  assert.equal(run!.report, "Updated MEMORY.md with the parser detail.");

  // The provider received the memory system prompt, the full main conversation and the instruction.
  const memoryRequests = requests.filter(
    (request) => typeof request.messages?.[0]?.content === "string" && String(request.messages[0].content).includes("memory agent"),
  );
  assert.equal(memoryRequests.length, 2, "one tool round and one final answer");
  const first = memoryRequests[0];
  const messages = first.messages ?? [];
  assert.equal(messages[0].role, "system");
  assert.equal(messages[1].role, "user");
  assert.equal(messages[1].content, userText);
  assert.equal(messages[2].role, "assistant");
  assert.equal(messages[2].content, assistantText);
  assert.equal(messages[3].role, "user");
  assert.match(String(messages[3].content), /Memory directory/);
  assert.equal(messages.length, 4, "system prompt + full conversation + instruction, nothing truncated");

  const toolNames = (first.tools ?? []).map((tool) => tool.function?.name).filter(Boolean).sort();
  assert.deepEqual(toolNames, [...MEMORY_AGENT_TOOLS].sort());
  assert.ok(!toolNames.includes("shall_tool"), "the memory agent never gets a shell");

  // The outside write was refused and the memory write landed.
  assert.equal(await readFile(join(root, "outside.txt"), "utf8").catch(() => null), null);
  const memory = (await listMemories()).find((file) => file.filename === "MEMORY.md")!;
  assert.match(await readFile(memory.file, "utf8"), /two-space indent/);

  // Events are flushed to SQLite (the same contract as a sub-agent run).
  await memoryAgentManager.flushAll();
  const snapshot = await memoryAgentManager.snapshot(run!.id);
  assert.ok(snapshot);
  assert.ok(snapshot!.lastSeq > 0);
  assert.ok(snapshot!.persistedSeq > 0);
  const calls = snapshot!.messages.flatMap((message) => message.toolCalls ?? []);
  assert.equal(calls.length, 2);
  const outside = calls.find((call) => call.args.includes("outside.txt"));
  const inside = calls.find((call) => call.args.includes("MEMORY.md"));
  assert.equal(outside?.status, "error");
  assert.match(outside?.output ?? "", /Refused/);
  assert.equal(inside?.status, "done");
  assert.equal(snapshot!.messages.at(-1)?.text, "Updated MEMORY.md with the parser detail.");

  const row = await db.get<{ status: string; report: string; persisted_seq: number; trigger: string }>(
    "SELECT status, report, persisted_seq, trigger FROM memory_runs WHERE id = ?",
    [run!.id],
  );
  assert.equal(row?.status, "idle");
  assert.equal(row?.report, "Updated MEMORY.md with the parser detail.");
  assert.ok((row?.persisted_seq ?? 0) > 0);
  assert.equal(row?.trigger, "manual");

  const status = await memoryAgentManager.status(session.id);
  assert.ok(status.files.some((file) => file.filename === "MEMORY.md"));
  assert.equal(status.runs[0]?.id, run!.id);
  // A finished pass does not schedule itself: only the next user message does.
  assert.equal(status.armed, false);
  await memoryAgentManager.noteUserInput(session.id);
  const afterInput = await memoryAgentManager.status(session.id);
  assert.equal(afterInput.armed, true);
  assert.ok(afterInput.nextRunAt != null && afterInput.nextRunAt > Date.now());
});
