import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-connect-"));
process.env.MISTGRAM_ROOT = root;

const accounts: Record<string, { status: string }> = {
  ca_gmail: { status: "ACTIVE" },
  ca_pending: { status: "INITIATED" },
};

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
          meta: {
            description: "Read and send email.",
            logo: "https://example.com/gmail.png",
            app_url: "https://mail.google.com",
            tools_count: 12,
          },
        },
      ],
      next_cursor: null,
    });
  }
  if (url.pathname === "/auth_configs" && req.method === "GET") {
    return send(200, {
      items: [{ id: "ac_gmail", auth_scheme: "OAUTH2", status: "ENABLED", is_composio_managed: true }],
    });
  }
  if (url.pathname === "/connected_accounts/link" && req.method === "POST") {
    return send(200, { redirect_url: "https://composio.test/oauth", connected_account_id: "ca_gmail" });
  }
  const accountMatch = url.pathname.match(/^\/connected_accounts\/([^/]+)$/);
  if (accountMatch && req.method === "GET") {
    const id = decodeURIComponent(accountMatch[1]);
    const account = accounts[id];
    if (!account) return send(404, { error: { message: "not found" } });
    return send(200, { id, toolkit: { slug: "gmail" }, status: account.status, user_id: "tester" });
  }
  if (url.pathname === "/connected_accounts" && req.method === "GET") {
    return send(200, { items: [], next_cursor: null });
  }
  if (url.pathname === "/tools" && req.method === "GET") {
    return send(200, {
      items: [
        {
          slug: "GMAIL_SEND_EMAIL",
          name: "Send email",
          description: "Send an email with Gmail.",
          toolkit: { slug: "gmail" },
          input_parameters: { to: { type: "string", required: true } },
        },
      ],
      next_cursor: null,
    });
  }
  return send(404, { error: { message: `No route ${req.method} ${url.pathname}` } });
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("Test server failed to bind");
process.env.COMPOSIO_API_URL = `http://127.0.0.1:${address.port}`;

const { ensureDatadir } = await import("../../datadir/index.ts");
ensureDatadir();
const { db } = await import("../../db/index.ts");
await db.init();

const { saveConnectorsStore, readConnectorsStore, resetConnectorsStoreCache } = await import("../../composio/store.ts");
const { resetCatalogCache } = await import("../../composio/catalog.ts");
const { waitForConnection } = await import("../../composio/connect.ts");
const { isComposioTool } = await import("../../composio/tools.ts");
const { connectApplicationsConnectorsTool } = await import("./tool.ts");

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
  await rm(root, { recursive: true, force: true });
});

function ctx(emitted: unknown[], signal = new AbortController().signal) {
  return {
    workspace: root,
    sessionId: "connectsession",
    signal,
    model: {},
    toolCallId: "call-1",
    emit: (event: unknown) => emitted.push(event),
  };
}

test("connect_applications_connectors asks for a Composio key first", async () => {
  resetConnectorsStoreCache();
  await saveConnectorsStore({ apiKey: "" });
  const result: any = await connectApplicationsConnectorsTool.execute({ connector_name: "gmail" }, ctx([]));
  assert.equal(result.isError, true);
  assert.match(result.output, /Settings → Connectors/);
});

test("connect_applications_connectors starts OAuth, emits the card and registers tools", async () => {
  resetConnectorsStoreCache();
  resetCatalogCache();
  await saveConnectorsStore({ apiKey: "comp_test", userId: "tester" });
  const emitted: any[] = [];
  const result: any = await connectApplicationsConnectorsTool.execute({ connector_name: "Gmail" }, ctx(emitted));
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /status=connected/);
  assert.equal(emitted.length, 2);
  assert.equal(emitted[0].type, "connector_connect");
  assert.equal(emitted[0].status, "pending");
  assert.equal(emitted[0].connector.slug, "gmail");
  assert.equal(emitted[0].connector.logo, "https://example.com/gmail.png");
  assert.equal(emitted[0].url, "https://composio.test/oauth");
  assert.equal(emitted[1].status, "connected");
  assert.equal(isComposioTool("GMAIL_SEND_EMAIL"), true);
  const store = await readConnectorsStore();
  assert.equal(store.connectors.gmail.status, "ACTIVE");
  assert.equal(store.connectors.gmail.connectedAccountId, "ca_gmail");
});

test("connect_applications_connectors is a no-op when the connector is already active", async () => {
  const emitted: any[] = [];
  const result: any = await connectApplicationsConnectorsTool.execute({ connector_name: "gmail" }, ctx(emitted));
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /already connected/);
  assert.equal(emitted.length, 0);
});

test("connect_applications_connectors reports unknown connector names", async () => {
  const result: any = await connectApplicationsConnectorsTool.execute({ connector_name: "nope" }, ctx([]));
  assert.equal(result.isError, true);
  assert.match(result.output, /No OAuth-compatible connector/);
});

test("waitForConnection times out without marking a pending account connected", async () => {
  const status = await waitForConnection("gmail", "ca_pending", { timeoutMs: 40, intervalMs: 10 });
  assert.equal(status.connected, false);
  assert.equal(status.status, "INITIATED");
  assert.equal(status.connectedAccountId, "ca_pending");
});
