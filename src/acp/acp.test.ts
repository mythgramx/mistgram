import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-acp-"));
process.env.MISTGRAM_ROOT = root;
process.env.MISTGRAM_ACP_CONFIG = join(root, "acp.json");

const { ensureDatadir } = await import("../datadir/index.ts");
const { db } = await import("../db/index.ts");
const { repo } = await import("../db/repo.ts");
const { client, methods } = await import("@agentclientprotocol/sdk");
const { createAcpApp } = await import("./app.ts");
const { loadAcpRuntime } = await import("./runtime.ts");
const { ensureCustomAgentStore, createCustomAgent } = await import("../customagents/store.ts");
const { resolveAcpRoot, readAcpConfig, writeAcpConfig } = await import("./config.ts");

ensureDatadir();
await db.init();
await ensureCustomAgentStore();

const filePath = join(root, "hello.txt");
await writeFile(filePath, "hello from the workspace\n", "utf8");

type Chunk = Record<string, unknown>;

function sse(res: import("node:http").ServerResponse, chunks: Chunk[], keepOpen = false) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  if (keepOpen) return;
  res.write("data: [DONE]\n\n");
  res.end();
}

function textChunk(text: string): Chunk {
  return { choices: [{ index: 0, delta: { content: text }, finish_reason: null }] };
}

function toolChunk(name: string, args: unknown): Chunk {
  return {
    choices: [
      {
        index: 0,
        delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name, arguments: JSON.stringify(args) } }] },
        finish_reason: null,
      },
    ],
  };
}

let provider: Server;
let baseUrl = "";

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
      const payload = JSON.parse(body || "{}") as { messages?: { role: string; content?: unknown }[] };
      const messages = payload.messages ?? [];
      const lastUser = [...messages].reverse().find((message) => message.role === "user");
      const prompt = typeof lastUser?.content === "string" ? lastUser.content : "";
      const hasToolResult = messages.some((message) => message.role === "tool");

      if (prompt.includes("SLOW")) {
        sse(res, [textChunk("working")], true);
        return;
      }
      if (prompt.includes("READFILE") && !hasToolResult) {
        sse(res, [toolChunk("file_read", { file_path: filePath })]);
        return;
      }
      sse(res, [textChunk("pong from mistgram"), { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }]);
    });
  });
  await new Promise<void>((done) => provider.listen(0, "127.0.0.1", () => done()));
  const address = provider.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/v1`;
});

after(async () => {
  await db.close();
  await new Promise<void>((done) => provider.close(() => done()));
  await rm(root, { recursive: true, force: true });
});

async function configureProvider() {
  await repo.upsertProvider({ id: "mock", name: "Mock", baseUrl, apiKey: "test", isCustom: true });
  await repo.replaceModels("mock", [
    { id: "mock-model", name: "Mock", contextWindow: 32000, maxOutput: 1024, vision: false, reasoning: false, tools: true, source: "manual" },
  ]);
  await repo.setSetting("default_provider", "mock");
  await repo.setSetting("default_model", "mock-model");
  await repo.setSetting("default_workspace", root);
  await repo.setSetting("reasoning_effort", "default");
}

interface Collected {
  updates: { sessionUpdate: string; [key: string]: unknown }[];
  text: string;
  thoughts: string;
}

type TestContext = Pick<import("@agentclientprotocol/sdk").ClientContext, "request" | "notify"> & {
  collected: Collected;
  handle: import("./app.ts").AcpAppHandle;
};

async function withClient(run: (ctx: TestContext) => Promise<void>): Promise<void> {
  const runtime = await loadAcpRuntime();
  const handle = createAcpApp(runtime);
  const collected: Collected = { updates: [], text: "", thoughts: "" };
  const clientApp = client({ name: "acp-test" });
  clientApp.onNotification(methods.client.session.update, ({ params }) => {
    const update = params.update as { sessionUpdate: string; content?: { type: string; text?: string } };
    collected.updates.push(update as never);
    if (update.content?.type === "text") {
      if (update.sessionUpdate === "agent_message_chunk") collected.text += update.content.text ?? "";
      if (update.sessionUpdate === "agent_thought_chunk") collected.thoughts += update.content.text ?? "";
    }
  });
  await clientApp.connectWith(handle.app, async (ctx) => {
    await run({ request: ctx.request.bind(ctx), notify: ctx.notify.bind(ctx), collected, handle });
  });
}

test("initialize advertises protocol v1 and the mistgram agent", async () => {
  await configureProvider();
  await withClient(async (ctx) => {
    const response = await ctx.request(methods.agent.initialize, {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } },
      clientInfo: { name: "test", version: "1.0.0" },
    });
    assert.equal(response.protocolVersion, 1);
    assert.equal(response.agentInfo?.name, "mistgram");
    assert.equal(response.agentCapabilities?.promptCapabilities?.image, true);
  });
});

test("session/new returns a session id", async () => {
  await configureProvider();
  await withClient(async (ctx) => {
    await ctx.request(methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const session = await ctx.request(methods.agent.session.new, { cwd: root, mcpServers: [] });
    assert.match(session.sessionId, /^acp_[a-z0-9]+$/);
    assert.ok(ctx.handle.sessions.has(session.sessionId));
  });
});

test("session/prompt streams text and returns end_turn", async () => {
  await configureProvider();
  await withClient(async (ctx) => {
    await ctx.request(methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const session = await ctx.request(methods.agent.session.new, { cwd: root, mcpServers: [] });
    const response = await ctx.request(methods.agent.session.prompt, {
      sessionId: session.sessionId,
      prompt: [{ type: "text", text: "say pong" }],
    });
    assert.equal(response.stopReason, "end_turn");
    assert.match(ctx.collected.text, /pong from mistgram/);
  });
});

test("tool calls run on the real filesystem and are reported to the editor", async () => {
  await configureProvider();
  await withClient(async (ctx) => {
    await ctx.request(methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const session = await ctx.request(methods.agent.session.new, { cwd: root, mcpServers: [] });
    const response = await ctx.request(methods.agent.session.prompt, {
      sessionId: session.sessionId,
      prompt: [{ type: "text", text: "READFILE please" }],
    });
    assert.equal(response.stopReason, "end_turn");

    const updates = ctx.collected.updates as { sessionUpdate: string; [key: string]: any }[];
    const call = updates.find((update) => update.sessionUpdate === "tool_call");
    assert.ok(call, "a tool_call update was sent");
    assert.equal(call?.name, "file_read");
    assert.equal(call?.kind, "read");
    assert.equal(call?.locations?.[0]?.path, filePath);

    const done = updates.find(
      (update) => update.sessionUpdate === "tool_call_update" && update.toolCallId === call?.toolCallId && update.status === "completed",
    );
    assert.ok(done, `the tool call completed: ${JSON.stringify(updates)}`);
    assert.match(JSON.stringify(done?.content), /hello from the workspace/);
    assert.match(ctx.collected.text, /pong from mistgram/);
  });
});

test("session/cancel aborts the running turn", async () => {
  await configureProvider();
  await withClient(async (ctx) => {
    await ctx.request(methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const session = await ctx.request(methods.agent.session.new, { cwd: root, mcpServers: [] });
    const pending = ctx.request(methods.agent.session.prompt, {
      sessionId: session.sessionId,
      prompt: [{ type: "text", text: "SLOW" }],
    });
    // The mock streams one chunk and then holds the connection open.
    await new Promise((done) => setTimeout(done, 150));
    await ctx.notify(methods.agent.session.cancel, { sessionId: session.sessionId });
    const response = await pending;
    assert.equal(response.stopReason, "cancelled");
  });
});

test("the ACP config file points at the app data", async () => {
  const written = writeAcpConfig({
    root,
    dataDir: join(root, ".mistgram"),
    workspace: root,
    agent: null,
    providerId: "mock",
    modelId: "mock-model",
  });
  assert.equal(written.root, root);
  const parsed = readAcpConfig();
  assert.equal(parsed?.dataDir, join(root, ".mistgram"));

  const saved = process.env.MISTGRAM_ROOT;
  delete process.env.MISTGRAM_ROOT;
  try {
    const resolved = resolveAcpRoot(root);
    assert.equal(resolved.dataDir, join(root, ".mistgram"));
    assert.equal(resolved.source, "config");
  } finally {
    process.env.MISTGRAM_ROOT = saved;
  }
});

test("a selected custom agent supplies the system prompt", async () => {
  await configureProvider();
  await createCustomAgent({
    name: "acp-helper",
    description: "Test agent",
    systemPrompt: "You are the ACP helper.",
    tools: ["file_read", "ask_for_something", "present_slides"],
  });
  await repo.setSetting("acp_agent", "acp-helper");
  const runtime = await loadAcpRuntime();
  assert.equal(runtime.agentName, "acp-helper");
  assert.match(runtime.systemPrompt ?? "", /ACP helper/);
  assert.deepEqual(runtime.allowedTools, ["file_read"]);
  await repo.setSetting("acp_agent", "default");
});

test("the editor snippet is the single-command config", async () => {
  const { editorConfigJson, acpOverview, setAcpAgent } = await import("./store.ts");
  const parsed = JSON.parse(editorConfigJson()) as { agent_servers: Record<string, { command: string; args: string[] }> };
  assert.deepEqual(parsed.agent_servers.mistgram, { command: "npx", args: ["--yes", "mistgram"] });

  await configureProvider();
  const overview = await setAcpAgent("default");
  assert.equal(overview.ready, true);
  assert.equal(overview.selectedAgent, "default");
  assert.equal(overview.provider?.id, "mock");
  assert.equal(overview.model?.id, "mock-model");
  assert.ok(overview.agents.some((agent) => agent.name === "default"));
  assert.equal((await acpOverview()).config?.providerId, "mock");
});
