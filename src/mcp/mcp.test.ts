import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-mcp-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../datadir/index.ts");
const { db } = await import("../db/index.ts");
const store = await import("./store.ts");
const manager = await import("./manager.ts");
const { completeOAuth } = await import("./oauth.ts");
const { parseLocalConfig } = await import("./config.ts");

ensureDatadir();
await db.init();
await store.ensureSettings();

const servers: Server[] = [];

after(async () => {
  await manager.shutdownMcp();
  for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
  await rm(root, { recursive: true, force: true });
});

async function listen(
  handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void | Promise<void>,
): Promise<string> {
  const server = createServer((req, res) => void handler(req, res));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => resolve(body));
  });
}

const STDIO_SERVER = `
const rl = require("node:readline").createInterface({ input: process.stdin });
const tools = [
  {
    name: "echo",
    description: "Echo the given text.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
  {
    name: "image_tool",
    description: "Return a tiny image.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "fail_me",
    description: "Always fails.",
    inputSchema: { type: "object", properties: {} },
  },
];
function send(message) { process.stdout.write(JSON.stringify(message) + "\\n"); }
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === "initialize") {
    return send({ jsonrpc: "2.0", id: msg.id, result: {
      protocolVersion: "2025-06-18",
      capabilities: { tools: { listChanged: true } },
      serverInfo: { name: "stdio-test", version: "1.2.3" },
      instructions: "Test server",
    }});
  }
  if (msg.method === "notifications/initialized") return;
  if (msg.method === "tools/list") {
    if (!msg.params || !msg.params.cursor) {
      return send({ jsonrpc: "2.0", id: msg.id, result: { tools: tools.slice(0, 2), nextCursor: "page-2" } });
    }
    return send({ jsonrpc: "2.0", id: msg.id, result: { tools: tools.slice(2) } });
  }
  if (msg.method === "tools/call") {
    const name = msg.params && msg.params.name;
    const args = (msg.params && msg.params.arguments) || {};
    if (name === "echo") {
      return send({ jsonrpc: "2.0", id: msg.id, result: {
        content: [{ type: "text", text: "echo: " + args.text }],
        structuredContent: { echoed: args.text },
      }});
    }
    if (name === "image_tool") {
      return send({ jsonrpc: "2.0", id: msg.id, result: {
        content: [{ type: "image", data: "aGk=", mimeType: "image/png" }],
      }});
    }
    return send({ jsonrpc: "2.0", id: msg.id, result: {
      content: [{ type: "text", text: "boom" }],
      isError: true,
    }});
  }
  if (msg.id !== undefined) {
    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "unknown method " + msg.method } });
  }
});
`;

test("parseLocalConfig accepts wrapper, bare object and JSON text", () => {
  const wrapped = parseLocalConfig({
    mcpServers: { files: { command: "npx", args: ["-y", "server-filesystem", "/tmp"], env: { TOKEN: "x" } } },
  });
  assert.equal(wrapped.command, "npx");
  assert.deepEqual(wrapped.args, ["-y", "server-filesystem", "/tmp"]);
  assert.deepEqual(wrapped.env, { TOKEN: "x" });

  const bare = parseLocalConfig({ command: "node", args: ["server.js"] });
  assert.equal(bare.command, "node");

  const text = parseLocalConfig('{"command":"python","args":["-m","mcp"]}');
  assert.equal(text.command, "python");
  assert.deepEqual(text.args, ["-m", "mcp"]);

  assert.throws(() => parseLocalConfig({}), /needs a "command"/);
  assert.throws(() => parseLocalConfig([]), /must be a JSON object/);
  assert.throws(
    () => parseLocalConfig({ mcpServers: { a: { command: "x" }, b: { command: "y" } } }),
    /Add one server at a time/,
  );
  assert.throws(() => parseLocalConfig("{not json}"), /not valid JSON/);
});

test("stdio transport connects, paginates tools and executes them", async () => {
  const script = join(root, "stdio-server.cjs");
  await writeFile(script, STDIO_SERVER, "utf8");
  const server = await store.createServer({
    kind: "local",
    name: "stdio test",
    description: "Local test server",
    command: process.execPath,
    args: [script],
  });

  const result = await manager.connectServer(server.id);
  assert.equal(result.connected, true, result.error);
  assert.equal(result.server.status, "connected");
  assert.equal(result.server.serverName, "stdio-test");
  assert.equal(result.server.serverVersion, "1.2.3");
  assert.equal(result.server.protocolVersion, "2025-06-18");

  const view = await manager.getMcpServerView(server.id);
  assert.ok(view);
  assert.deepEqual(
    view.tools.map((tool) => tool.name).sort(),
    ["echo", "fail_me", "image_tool"],
  );
  assert.ok(view.tools.every((tool) => tool.exposedName.startsWith("stdio_test__")));
  assert.equal(view.enabledToolCount, 3);

  await manager.rebuildRegistry();
  const echo = view.tools.find((tool) => tool.name === "echo")!;
  assert.ok(manager.isMcpTool(echo.exposedName));
  const specs = manager.mcpToolSpecs();
  assert.ok(specs.some((spec) => spec.function.name === echo.exposedName));

  const output = await manager.executeMcpTool(echo.exposedName, { text: "hello" });
  assert.match(output, /echo: hello/);
  assert.match(output, /structured content/i);

  const imageTool = view.tools.find((tool) => tool.name === "image_tool")!;
  const images: string[] = [];
  const imageOutput = await manager.executeMcpTool(imageTool.exposedName, {}, { onImages: (list) => images.push(...list) });
  assert.match(imageOutput, /image attached/);
  assert.deepEqual(images, ["data:image/png;base64,aGk="]);

  const failing = view.tools.find((tool) => tool.name === "fail_me")!;
  await assert.rejects(() => manager.executeMcpTool(failing.exposedName, {}), /boom/);

  // Disabling a tool removes it from the model-facing specs but keeps the row.
  await manager.setMcpToolEnabled(server.id, "echo", false);
  assert.equal(manager.mcpToolSpecs().some((spec) => spec.function.name === echo.exposedName), false);
  const afterDisable = await manager.getMcpServerView(server.id);
  assert.equal(afterDisable?.enabledToolCount, 2);
  assert.equal(afterDisable?.tools.find((tool) => tool.name === "echo")?.enabled, false);

  // Re-enabling and reconnecting keeps the user's choice.
  await manager.setMcpToolEnabled(server.id, "echo", true);
  await manager.disconnectServer(server.id);
  assert.equal((await manager.getMcpServerView(server.id))?.status, "disconnected");
  const reconnected = await manager.connectServer(server.id);
  assert.equal(reconnected.connected, true);
  assert.equal((await manager.getMcpServerView(server.id))?.enabledToolCount, 3);

  await manager.disconnectServer(server.id);
});

test("streamable HTTP transport handles JSON and SSE responses", async () => {
  const base = await listen(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const message = JSON.parse(await readBody(req));
    const reply = (result: unknown) => {
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sess-1" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    };
    if (message.method === "initialize") {
      return reply({ protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "http-test", version: "9" } });
    }
    if (message.method === "notifications/initialized") {
      res.writeHead(202).end();
      return;
    }
    if (message.method === "tools/list") {
      // Answer over SSE to exercise the event-stream path.
      res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "sess-1" });
      res.write(
        `event: message\ndata: ${JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          result: { tools: [{ name: "search", description: "Search things", inputSchema: { type: "object", properties: {} } }] },
        })}\n\n`,
      );
      res.end();
      return;
    }
    if (message.method === "tools/call") {
      return reply({ content: [{ type: "text", text: `found ${message.params.arguments.query}` }] });
    }
    reply({});
  });

  const server = await store.createServer({
    kind: "remote",
    name: "http test",
    description: "Remote test server",
    url: `${base}/mcp`,
    authType: "no_auth",
  });
  const result = await manager.connectServer(server.id);
  assert.equal(result.connected, true, result.error);
  const view = await manager.getMcpServerView(server.id);
  assert.equal(view?.tools.length, 1);
  assert.equal(view?.tools[0].exposedName, "http_test__search");

  await manager.rebuildRegistry();
  const output = await manager.executeMcpTool("http_test__search", { query: "mcp" });
  assert.equal(output, "found mcp");
  await manager.disconnectServer(server.id);
});

test("legacy HTTP+SSE servers fall back to the endpoint handshake", async () => {
  const streamClients = new Set<import("node:http").ServerResponse>();
  const base = await listen(async (req, res) => {
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(`event: endpoint\ndata: /messages\n\n`);
      streamClients.add(res);
      req.on("close", () => streamClients.delete(res));
      return;
    }
    if (req.method === "POST" && req.url === "/mcp") {
      // Old servers reject the streamable initialize.
      res.writeHead(405).end();
      return;
    }
    const message = JSON.parse(await readBody(req));
    const send = (result: unknown) => {
      const payload = JSON.stringify({ jsonrpc: "2.0", id: message.id, result });
      for (const client of streamClients) client.write(`event: message\ndata: ${payload}\n\n`);
    };
    if (message.method === "initialize") {
      send({ protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "legacy-test", version: "1" } });
    } else if (message.method === "tools/list") {
      send({ tools: [{ name: "legacy_tool", description: "Old transport", inputSchema: { type: "object", properties: {} } }] });
    } else if (message.method === "tools/call") {
      send({ content: [{ type: "text", text: "legacy ok" }] });
    }
    res.writeHead(202).end();
  });

  const server = await store.createServer({
    kind: "remote",
    name: "legacy test",
    description: "Legacy SSE server",
    url: `${base}/mcp`,
    authType: "no_auth",
  });
  const result = await manager.connectServer(server.id);
  assert.equal(result.connected, true, result.error);
  const view = await manager.getMcpServerView(server.id);
  assert.equal(view?.tools[0].name, "legacy_tool");
  await manager.rebuildRegistry();
  assert.equal(await manager.executeMcpTool("legacy_test__legacy_tool", {}), "legacy ok");
  await manager.disconnectServer(server.id);
});

test("OAuth: discovery, dynamic registration, PKCE exchange and bearer requests", async () => {
  let authorized = false;
  let receivedToken = "";
  let challenge = "";
  const base = await listen(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/.well-known/oauth-protected-resource") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          resource: `${base}/mcp`,
          authorization_servers: [base],
          scopes_supported: ["mcp:read"],
        }),
      );
      return;
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
          scopes_supported: ["mcp:read"],
        }),
      );
      return;
    }
    if (url.pathname === "/register") {
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ client_id: "client-abc", token_endpoint_auth_method: "none" }));
      return;
    }
    if (url.pathname === "/token") {
      const params = new URLSearchParams(await readBody(req));
      challenge = params.get("code_verifier") ?? "";
      authorized = params.get("code") === "code-1" && Boolean(challenge);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ access_token: "token-123", token_type: "Bearer", expires_in: 3600 }));
      return;
    }
    if (url.pathname === "/mcp") {
      if (req.method !== "POST") {
        res.writeHead(204).end();
        return;
      }
      const auth = req.headers.authorization ?? "";
      if (auth !== "Bearer token-123") {
        res.writeHead(401, {
          "content-type": "application/json",
          "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
        });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      receivedToken = auth;
      const message = JSON.parse(await readBody(req));
      const reply = (result: unknown) => {
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "oauth-session" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
      };
      if (message.method === "initialize") {
        return reply({ protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "oauth-test", version: "1" } });
      }
      if (message.method === "notifications/initialized") {
        res.writeHead(202).end();
        return;
      }
      if (message.method === "tools/list") {
        return reply({ tools: [{ name: "secure_tool", description: "Needs auth", inputSchema: { type: "object", properties: {} } }] });
      }
      return reply({});
    }
    res.writeHead(404).end();
  });

  const server = await store.createServer({
    kind: "remote",
    name: "oauth test",
    description: "OAuth protected server",
    url: `${base}/mcp`,
    authType: "oauth",
  });

  const first = await manager.connectServer(server.id, { redirectUri: `${base}/callback` });
  assert.equal(first.connected, false);
  assert.equal(first.needsAuth, true, first.error);
  assert.ok(first.authUrl);
  const authUrl = new URL(first.authUrl!);
  assert.equal(authUrl.searchParams.get("client_id"), "client-abc");
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
  assert.ok(authUrl.searchParams.get("code_challenge"));
  assert.equal(authUrl.searchParams.get("resource"), `${base}/mcp`);
  assert.equal(authUrl.searchParams.get("scope"), "mcp:read");
  assert.equal((await manager.getMcpServerView(server.id))?.status, "needs_auth");

  const state = authUrl.searchParams.get("state")!;
  const completed = await completeOAuth("code-1", state);
  assert.equal(completed.serverId, server.id);
  assert.equal(authorized, true);
  assert.ok(challenge.length > 20);

  const second = await manager.connectServer(server.id);
  assert.equal(second.connected, true, second.error);
  assert.equal(receivedToken, "Bearer token-123");
  const view = await manager.getMcpServerView(server.id);
  assert.equal(view?.tools[0].name, "secure_tool");
  assert.equal(view?.authType, "oauth");
  await manager.disconnectServer(server.id);

  // A no_auth server that answers 401 gets an actionable error instead of a browser flow.
  const plain = await store.createServer({
    kind: "remote",
    name: "needs auth",
    description: "401 without oauth",
    url: `${base}/mcp`,
    authType: "no_auth",
  });
  const third = await manager.connectServer(plain.id);
  assert.equal(third.connected, false);
  assert.match(third.error ?? "", /requires authentication/i);
});

test("exposed names stay unique and within the model's 64-character limit", async () => {
  const taken = new Set<string>();
  const long = "x".repeat(90);
  const a = await store.createServer({
    kind: "remote",
    name: "Server One",
    description: "First",
    url: "https://example.com/mcp",
    authType: "no_auth",
  });
  const b = await store.createServer({
    kind: "remote",
    name: "Server One",
    description: "Second",
    url: "https://example.com/mcp",
    authType: "no_auth",
  });
  const namesA = manager.assignExposedNames(a, [{ name: long }], taken);
  const namesB = manager.assignExposedNames(b, [{ name: long }], taken);
  const first = namesA.get(long)!;
  const second = namesB.get(long)!;
  assert.notEqual(first, second);
  for (const name of [first, second]) {
    assert.match(name, /^[A-Za-z0-9_-]{1,64}$/);
  }
  await store.deleteServer(a.id);
  await store.deleteServer(b.id);
});
