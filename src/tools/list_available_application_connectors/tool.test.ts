import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-list-connectors-"));
process.env.MISTGRAM_ROOT = root;

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/toolkits") {
    return send(200, {
      items: [
        {
          slug: "gmail",
          name: "Gmail",
          auth_schemes: ["OAUTH2"],
          meta: { description: "Read and send email.", tools_count: 12 },
        },
        {
          slug: "slack",
          name: "Slack",
          composio_managed_auth_schemes: ["oauth2"],
          meta: { description: "Team chat.", tools_count: 8 },
        },
        {
          slug: "api_key_app",
          name: "API Key App",
          auth_schemes: ["API_KEY"],
          meta: { description: "Not OAuth.", tools_count: 2 },
        },
      ],
      next_cursor: null,
    });
  }
  if (url.pathname === "/connected_accounts") {
    return send(200, {
      items: [{ id: "ca_gmail", toolkit: { slug: "gmail" }, status: "ACTIVE", user_id: "tester" }],
      next_cursor: null,
    });
  }
  return send(404, { error: { message: `No route ${url.pathname}` } });
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("Test server failed to bind");
process.env.COMPOSIO_API_URL = `http://127.0.0.1:${address.port}`;

const { ensureDatadir } = await import("../../datadir/index.ts");
ensureDatadir();
const { db } = await import("../../db/index.ts");
await db.init();

const { saveConnectorsStore, resetConnectorsStoreCache } = await import("../../composio/store.ts");
const { resetCatalogCache } = await import("../../composio/catalog.ts");
const { listAvailableConnectorsTool } = await import("./tool.ts");

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
  await rm(root, { recursive: true, force: true });
});

const ctx = () => ({
  workspace: root,
  sessionId: "listsession",
  signal: new AbortController().signal,
  model: {},
});

test("list_available_application_connectors requires a Composio API key", async () => {
  resetConnectorsStoreCache();
  await saveConnectorsStore({ apiKey: "" });
  const result: any = await listAvailableConnectorsTool.execute({}, ctx());
  assert.equal(result.isError, true);
  assert.match(result.output, /Settings → Connectors/);
});

test("list_available_application_connectors returns every OAuth connector with state", async () => {
  resetConnectorsStoreCache();
  resetCatalogCache();
  await saveConnectorsStore({ apiKey: "comp_test", userId: "tester" });
  const result: any = await listAvailableConnectorsTool.execute({}, ctx());
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /2 OAuth-compatible, 1 connected/);
  assert.match(result.output, /gmail — Gmail \[connected\]/);
  assert.match(result.output, /slack — Slack \[not connected\]/);
  assert.doesNotMatch(result.output, /api_key_app/);
});
