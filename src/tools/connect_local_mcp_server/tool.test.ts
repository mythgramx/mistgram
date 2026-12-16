import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-connect-local-mcp-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const store = await import("../../mcp/store.ts");
const manager = await import("../../mcp/manager.ts");
const { connectLocalMcpServerTool } = await import("./tool.ts");

ensureDatadir();
await db.init();
await store.ensureSettings();

after(async () => {
  await manager.shutdownMcp();
  await db.close();
  await rm(root, { recursive: true, force: true });
});


function resultOf(value: { output: string; isError?: boolean } | string): { output: string; isError?: boolean } {
  return typeof value === "string" ? { output: value } : value;
}

const ctx = {
  workspace: root,
  sessionId: "session",
  signal: new AbortController().signal,
  model: {},
};

const SERVER = `
const rl = require("node:readline").createInterface({ input: process.stdin });
function send(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    return send({ jsonrpc: "2.0", id: msg.id, result: {
      protocolVersion: "2025-06-18", capabilities: { tools: {} },
      serverInfo: { name: "local-tools", version: "1.0.0" },
    }});
  }
  if (msg.method === "notifications/initialized") return;
  if (msg.method === "tools/list") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { tools: [
      { name: "read_note", description: "Read a note", inputSchema: { type: "object", properties: {} } },
    ]}});
  }
  if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "nope" } });
});
`;

test("connects a local stdio server from its configuration JSON", async () => {
  const script = join(root, "local-server.cjs");
  await writeFile(script, SERVER, "utf8");

  const result = resultOf(await connectLocalMcpServerTool.execute(
    {
      mcp_server_name: "Notes",
      mcp_server_description: "Local notes server",
      mcpconfig_json: { command: process.execPath, args: [script] },
    },
    ctx,
  ));

  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /status=connected/);
  assert.match(result.output, /Notes — local · connected · 1 tools \(1 enabled\)/);
  assert.match(result.output, /tools: read_note/);

  const servers = await store.listServers();
  assert.equal(servers.length, 1);
  assert.equal(servers[0].kind, "local");
  assert.equal(servers[0].description, "Local notes server");
  assert.deepEqual(servers[0].args, [script]);
  assert.match(servers[0].configJson ?? "", /"command"/);

  const view = await manager.getMcpServerView(servers[0].id);
  assert.equal(view?.tools[0].exposedName, "notes__read_note");
  await manager.disconnectServer(servers[0].id);
});

test("rejects an invalid configuration without saving a server", async () => {
  const before = (await store.listServers()).length;
  const result = resultOf(await connectLocalMcpServerTool.execute(
    {
      mcp_server_name: "Broken",
      mcp_server_description: "No command",
      mcpconfig_json: { args: ["x"] },
    },
    ctx,
  ));
  assert.equal(result.isError, true);
  assert.match(result.output, /needs a "command"/);
  assert.equal((await store.listServers()).length, before);
});

test("reports a server that cannot start", async () => {
  const result = resultOf(await connectLocalMcpServerTool.execute(
    {
      mcp_server_name: "Missing binary",
      mcp_server_description: "Command does not exist",
      mcpconfig_json: { command: "mistgram-definitely-missing-binary", args: [] },
    },
    ctx,
  ));
  assert.equal(result.isError, true);
  assert.match(result.output, /status=error/);
  assert.match(result.output, /did not start|ENOENT|exited/i);
});
