import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-list-mcp-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const store = await import("../../mcp/store.ts");
const manager = await import("../../mcp/manager.ts");
const { listAvailableMcpServersTool } = await import("./tool.ts");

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

test("reports the empty state with a next step", async () => {
  const result = resultOf(await listAvailableMcpServersTool.execute({}, ctx));
  assert.equal(result.isError, undefined);
  assert.match(result.output, /No MCP servers are configured yet/);
  assert.match(result.output, /connect_remote_mcp/);
});

test("lists name, kind, status, tool counts and disabled tools", async () => {
  const remote = await store.createServer({
    kind: "remote",
    name: "GitHub",
    description: "Issues and pull requests",
    url: "https://mcp.example.com/mcp",
    authType: "oauth",
  });
  const local = await store.createServer({
    kind: "local",
    name: "Files",
    description: "Filesystem access",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
  });
  await store.replaceTools(
    remote.id,
    [
      { name: "create_issue", description: "Create an issue", inputSchema: { type: "object", properties: {} } },
      { name: "list_repos", description: "List repos", inputSchema: { type: "object", properties: {} } },
      { name: "delete_repo", description: "Delete a repo", inputSchema: { type: "object", properties: {} } },
    ],
    new Map([
      ["create_issue", "github__create_issue"],
      ["list_repos", "github__list_repos"],
      ["delete_repo", "github__delete_repo"],
    ]),
  );
  await store.setToolEnabled(remote.id, "delete_repo", false);
  await store.setServerStatus(remote.id, "connected", { toolCount: 3, serverName: "github-mcp" });
  await store.setServerStatus(local.id, "error", { statusMessage: "spawn npx ENOENT" });
  await manager.rebuildRegistry();

  const result = resultOf(await listAvailableMcpServersTool.execute({}, ctx));
  assert.equal(result.isError, undefined);
  assert.match(result.output, /2 configured, 1 connected, 3 tools, 2 enabled/);
  assert.match(result.output, /- GitHub — remote · OAuth · connected · 3 tools \(2 enabled\)/);
  assert.match(result.output, /tools: create_issue, list_repos/);
  assert.match(result.output, /disabled: delete_repo/);
  assert.match(result.output, /Issues and pull requests/);
  assert.match(result.output, /- Files — local · error: spawn npx ENOENT/);
});
