import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-connect-remote-mcp-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const store = await import("../../mcp/store.ts");
const manager = await import("../../mcp/manager.ts");
const { connectRemoteMcpTool } = await import("./tool.ts");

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

function resultOf(value: { output: string; isError?: boolean } | string): { output: string; isError?: boolean } {
  return typeof value === "string" ? { output: value } : value;
}

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => resolve(body));
  });
}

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

const ctx = () => ({
  workspace: root,
  sessionId: "session",
  signal: new AbortController().signal,
  model: {},
});

test("connects an unauthenticated remote server and registers its tools", async () => {
  const base = await listen(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(204).end();
      return;
    }
    const message = JSON.parse(await readBody(req));
    const reply = (result: unknown) => {
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    };
    if (message.method === "initialize") {
      return reply({ protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "weather", version: "2.0" } });
    }
    if (message.method === "notifications/initialized") {
      res.writeHead(202).end();
      return;
    }
    if (message.method === "tools/list") {
      return reply({
        tools: [
          { name: "get_forecast", description: "Weather forecast", inputSchema: { type: "object", properties: {} } },
          { name: "get_alerts", description: "Weather alerts", inputSchema: { type: "object", properties: {} } },
        ],
      });
    }
    reply({});
  });

  const result = resultOf(
    await connectRemoteMcpTool.execute(
      {
        mcp_server_name: "Weather",
        mcp_server_description: "Forecasts and alerts",
        url: `${base}/mcp`,
        auth_type: "no_auth",
      },
      ctx(),
    ),
  );

  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /status=connected/);
  assert.match(result.output, /Weather — remote · no auth · connected · 2 tools \(2 enabled\)/);

  const created = (await store.listServers()).find((server) => server.name === "Weather");
  assert.ok(created);
  assert.equal(created.kind, "remote");
  assert.equal(created.authType, "no_auth");
  assert.match(created.logoUrl ?? "", /google\.com\/s2\/favicons/);

  await manager.rebuildRegistry();
  assert.ok(manager.isMcpTool("weather__get_forecast"));
  await manager.disconnectServer(created.id);
});

test("oauth servers return a connect card and stop cleanly when cancelled", async () => {
  const base = await listen(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/.well-known/oauth-protected-resource") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ["mcp"] }));
      return;
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
        }),
      );
      return;
    }
    if (url.pathname === "/register") {
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ client_id: "client-1" }));
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(204).end();
      return;
    }
    if (url.pathname === "/mcp") {
      res.writeHead(401, {
        "content-type": "application/json",
        "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
      });
      res.end(JSON.stringify({ error: "unauthorized" }));
    }
  });

  const controller = new AbortController();
  const events: { status: string; url?: string | null; name?: string }[] = [];
  const result = resultOf(
    await connectRemoteMcpTool.execute(
      {
        mcp_server_name: "Private",
        mcp_server_description: "OAuth protected",
        url: `${base}/mcp`,
        auth_type: "oauth",
      },
      {
        workspace: root,
        sessionId: "session",
        signal: controller.signal,
        model: {},
        toolCallId: "call-1",
        emit: (event) => {
          if (event.type !== "mcp_connect") return;
          events.push({ status: event.status, url: event.url, name: event.server.name });
          if (event.status === "pending") controller.abort();
        },
      },
    ),
  );

  assert.equal(result.isError, true);
  assert.match(result.output, /cancelled/i);
  const pending = events.find((event) => event.status === "pending");
  assert.ok(pending, "a pending connect event is emitted");
  assert.equal(pending?.name, "Private");
  assert.match(pending?.url ?? "", /\/authorize\?/);
  assert.match(pending?.url ?? "", /code_challenge=/);
  assert.equal(events.at(-1)?.status, "failed");

  const created = (await store.listServers()).find((server) => server.name === "Private");
  assert.ok(created);
  assert.equal(created.authType, "oauth");
  assert.equal((await manager.getMcpServerView(created.id))?.status, "needs_auth");
});

test("rejects an invalid URL and explains the auth mismatch", async () => {
  const invalid = resultOf(
    await connectRemoteMcpTool.execute(
      {
        mcp_server_name: "Bad",
        mcp_server_description: "Bad URL",
        url: "ftp://example.com",
        auth_type: "no_auth",
      },
      ctx(),
    ),
  );
  assert.equal(invalid.isError, true);
  assert.match(invalid.output, /http:\/\/ or https:\/\//);

  const base = await listen(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(204).end();
      return;
    }
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "unauthorized" }));
  });
  const mismatch = resultOf(
    await connectRemoteMcpTool.execute(
      {
        mcp_server_name: "Needs auth",
        mcp_server_description: "401 without oauth",
        url: `${base}/mcp`,
        auth_type: "no_auth",
      },
      ctx(),
    ),
  );
  assert.equal(mismatch.isError, true);
  assert.match(mismatch.output, /auth_type=oauth/);
});
