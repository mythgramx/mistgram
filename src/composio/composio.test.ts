import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-connectors-"));
process.env.MISTGRAM_ROOT = root;

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/toolkits") {
    const cursor = url.searchParams.get("cursor");
    if (!cursor) {
      return send(200, {
        items: [
          {
            slug: "gmail",
            name: "Gmail",
            auth_schemes: ["OAUTH2"],
            composio_managed_auth_schemes: ["OAUTH2"],
            meta: {
              description: "Read and send email.",
              logo: "https://example.com/gmail.png",
              app_url: "https://mail.google.com",
              categories: [{ id: "email", name: "Email" }],
              tools_count: 12,
            },
          },
          {
            slug: "api_key_app",
            name: "API Key App",
            auth_schemes: ["API_KEY"],
            meta: { description: "Not OAuth.", tools_count: 2 },
          },
          {
            slug: "airtable_mcp",
            name: "Airtable MCP",
            auth_schemes: ["DCR_OAUTH"],
            composio_managed_auth_schemes: [],
            meta: { description: "MCP database.", tools_count: 62 },
          },
          {
            slug: "twitter",
            name: "Twitter",
            auth_schemes: ["OAUTH2"],
            composio_managed_auth_schemes: [],
            meta: { description: "Social network.", tools_count: 20 },
          },
        ],
        next_cursor: "page-2",
      });
    }
    return send(200, {
      items: [
        {
          slug: "slack",
          name: "Slack",
          auth_schemes: ["OAUTH2"],
          meta: { description: "Team chat.", tools_count: 8 },
        },
      ],
      next_cursor: null,
    });
  }
  if (url.pathname === "/toolkits/gmail") {
    return send(200, { composio_managed_auth_schemes: ["OAUTH2"], auth_config_details: [] });
  }
  if (url.pathname === "/toolkits/airtable_mcp") {
    return send(200, {
      auth_config_details: [
        { mode: "DCR_OAUTH", fields: { auth_config_creation: { required: [], optional: [] } } },
      ],
    });
  }
  if (url.pathname === "/toolkits/twitter") {
    return send(200, {
      auth_config_details: [
        {
          mode: "OAUTH2",
          fields: {
            auth_config_creation: {
              required: [
                { name: "client_id", displayName: "Client id", type: "string", required: true, description: "App client id" },
                { name: "client_secret", displayName: "Client secret", type: "string", required: true, description: "App client secret" },
              ],
              optional: [
                { name: "scopes", displayName: "Scopes", type: "string", required: false, default: "tweet.read" },
              ],
            },
          },
        },
      ],
    });
  }
  if (url.pathname === "/auth_configs") {
    if (req.method === "GET") return send(200, { items: [] });
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}");
      const slug = String(parsed.toolkit?.slug ?? "");
      const type = String(parsed.auth_config?.type ?? "");
      if (slug === "twitter" && type === "use_custom_auth" && !parsed.auth_config?.credentials?.client_id) {
        return send(400, { error: { message: "Missing required field client_id" } });
      }
      return send(201, {
        auth_config: { id: `ac_${slug}_${type === "use_custom_auth" ? "custom" : "managed"}` },
      });
    });
    return;
  }
  if (url.pathname === "/connected_accounts") {
    return send(200, {
      items: [{ id: "ca_gmail", toolkit: { slug: "gmail" }, status: "ACTIVE", user_id: "tester" }],
    });
  }
  if (url.pathname === "/tools") {
    return send(200, {
      items: [
        {
          slug: "GMAIL_SEND_EMAIL",
          name: "Send email",
          description: "Send an email with Gmail.",
          toolkit: { slug: "gmail" },
          input_parameters: { to: { type: "string", description: "Recipient", required: true } },
        },
      ],
      next_cursor: null,
    });
  }
  if (url.pathname.startsWith("/tools/execute/") && req.method === "POST") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () =>
      send(200, {
        successful: true,
        data: { tool: url.pathname.split("/").pop(), args: JSON.parse(body || "{}") },
      }),
    );
    return;
  }
  return send(404, { error: { message: `No route ${url.pathname}` } });
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("Test server failed to bind");
process.env.COMPOSIO_API_URL = `http://127.0.0.1:${address.port}`;

const { ensureDatadir } = await import("../datadir/index.ts");
ensureDatadir();
const { db } = await import("../db/index.ts");
await db.init();

const {
  isOAuthToolkit,
  fetchOAuthToolkits,
  fetchToolkitTools,
  inputParametersToSchema,
  ensureAuthConfig,
  fetchToolkitAuthInfo,
  AuthCredentialsRequiredError,
} = await import("./client.ts");
const { getConnectorViews, findConnector, subAgentToolkitSlugs, resetCatalogCache } = await import("./catalog.ts");
const {
  readConnectorsStore,
  saveConnectorsStore,
  updateConnectorConfig,
  getConnectorConfig,
  resetConnectorsStoreCache,
} = await import("./store.ts");
const { listAvailableConnectorsTool } = await import("../tools/list_available_application_connectors/tool.ts");
const { clearComposioTools, registerToolkitTools } = await import("./tools.ts");
const { executeTool, toolSpecs } = await import("../tools/index.ts");

const ctx = () => ({
  workspace: root,
  sessionId: "connectorsession",
  signal: new AbortController().signal,
  model: {},
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("isOAuthToolkit accepts every OAuth scheme and rejects API keys", () => {
  assert.equal(isOAuthToolkit({ auth_schemes: ["OAUTH2"] }), true);
  assert.equal(isOAuthToolkit({ composio_managed_auth_schemes: ["oauth1"] }), true);
  assert.equal(isOAuthToolkit({ auth_schemes: ["DCR_OAUTH"] }), true);
  assert.equal(isOAuthToolkit({ auth_schemes: ["S2S_OAUTH2"] }), true);
  assert.equal(isOAuthToolkit({ auth_schemes: ["CIMD_OAUTH"] }), true);
  assert.equal(isOAuthToolkit({ auth_schemes: ["API_KEY"] }), false);
  assert.equal(isOAuthToolkit({}), false);
});

test("fetchOAuthToolkits fetches every page and keeps only OAuth connectors", async () => {
  const toolkits = await fetchOAuthToolkits("comp_test");
  assert.deepEqual(toolkits.map((toolkit) => toolkit.slug).sort(), [
    "airtable_mcp",
    "gmail",
    "slack",
    "twitter",
  ]);
  const gmail = toolkits.find((toolkit) => toolkit.slug === "gmail");
  assert.equal(gmail?.name, "Gmail");
  assert.equal(gmail?.logo, "https://example.com/gmail.png");
  assert.equal(gmail?.appUrl, "https://mail.google.com");
  assert.equal(gmail?.toolsCount, 12);
  assert.deepEqual(gmail?.categories, [{ id: "email", name: "Email" }]);
});

test("inputParametersToSchema converts Composio parameters to JSON Schema", () => {
  const schema = inputParametersToSchema({
    query: { type: "string", description: "Search text", required: true },
    limit: { type: "integer", default: 10 },
    mode: { type: "string", enum: ["fast", "full"] },
  });
  assert.deepEqual(schema, {
    type: "object",
    properties: {
      query: { type: "string", description: "Search text" },
      limit: { type: "integer", default: 10 },
      mode: { type: "string", enum: ["fast", "full"] },
    },
    required: ["query"],
    additionalProperties: false,
  });
});

test("connector store persists the API key, user id and per-connector access", async () => {
  resetConnectorsStoreCache();
  await saveConnectorsStore({ apiKey: " comp_test ", userId: "tester", subAgentAccess: true });
  await updateConnectorConfig("gmail", {
    connectedAccountId: "ca_gmail",
    status: "ACTIVE",
    allowSubAgents: true,
    alias: "Gmail",
  });
  resetConnectorsStoreCache();
  const store = await readConnectorsStore();
  assert.equal(store.apiKey, "comp_test");
  assert.equal(store.userId, "tester");
  assert.equal(store.subAgentAccess, true);
  const config = await getConnectorConfig("gmail");
  assert.equal(config.connectedAccountId, "ca_gmail");
  assert.equal(config.status, "ACTIVE");
  assert.equal(config.allowSubAgents, true);
  assert.equal(config.enabled, true);
  assert.deepEqual(await subAgentToolkitSlugs(), ["gmail"]);
});

test("getConnectorViews merges connected accounts and sorts connected first", async () => {
  resetCatalogCache();
  const { connectors, stale } = await getConnectorViews("comp_test");
  assert.equal(stale, false);
  assert.deepEqual(connectors.map((connector) => connector.slug), [
    "gmail",
    "airtable_mcp",
    "slack",
    "twitter",
  ]);
  assert.equal(connectors[0].connected, true);
  assert.equal(connectors.find((connector) => connector.slug === "gmail")?.managedAuth, true);
  assert.equal(connectors.find((connector) => connector.slug === "twitter")?.managedAuth, false);
  assert.equal(connectors.find((connector) => connector.slug === "twitter")?.authScheme, "OAUTH2");
  assert.equal(connectors[0].connectedAccountId, "ca_gmail");
  assert.equal(connectors[0].allowSubAgents, true);
  assert.equal(connectors[1].connected, false);
  assert.equal((await findConnector("comp_test", "Gmail"))?.slug, "gmail");
  assert.equal((await findConnector("comp_test", "gmail"))?.slug, "gmail");
  assert.equal(await findConnector("comp_test", "missing"), null);
});

test("list_available_application_connectors reports only OAuth connectors", async () => {
  const result: any = await listAvailableConnectorsTool.execute({}, ctx());
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /4 OAuth-compatible, 1 connected/);
  assert.match(result.output, /gmail — Gmail \[connected\]/);
  assert.match(result.output, /slack — Slack \[not connected\]/);
  assert.doesNotMatch(result.output, /api_key_app/);
  assert.match(result.output, /twitter — Twitter \[not connected\].*OAUTH2.*app credentials required/);
});

test("fetchToolkitAuthInfo exposes required custom OAuth fields", async () => {
  const catalog = await fetchOAuthToolkits("comp_test");
  const twitter = catalog.find((toolkit) => toolkit.slug === "twitter");
  assert.ok(twitter);
  const info = await fetchToolkitAuthInfo("comp_test", twitter);
  assert.equal(info.managed, false);
  assert.equal(info.authScheme, "OAUTH2");
  assert.deepEqual(info.fields.map((field) => field.name), ["client_id", "client_secret", "scopes"]);
  assert.equal(info.fields.find((field) => field.name === "client_id")?.required, true);
  assert.equal(info.fields.find((field) => field.name === "client_secret")?.secret, true);
  assert.equal(info.fields.find((field) => field.name === "scopes")?.required, false);
});

test("ensureAuthConfig handles managed, DCR and custom OAuth configs", async () => {
  const catalog = await fetchOAuthToolkits("comp_test");
  const gmail = catalog.find((toolkit) => toolkit.slug === "gmail");
  const airtable = catalog.find((toolkit) => toolkit.slug === "airtable_mcp");
  const twitter = catalog.find((toolkit) => toolkit.slug === "twitter");
  assert.ok(gmail && airtable && twitter);

  assert.equal(await ensureAuthConfig("comp_test", gmail), "ac_gmail_managed");
  assert.equal(await ensureAuthConfig("comp_test", airtable), "ac_airtable_mcp_custom");
  await assert.rejects(
    () => ensureAuthConfig("comp_test", twitter),
    (err: unknown) =>
      err instanceof AuthCredentialsRequiredError &&
      err.info.authScheme === "OAUTH2" &&
      err.info.fields.some((field) => field.name === "client_id" && field.required),
  );
  assert.equal(
    await ensureAuthConfig("comp_test", twitter, { client_id: "id", client_secret: "secret" }),
    "ac_twitter_custom",
  );
});

test("connected connector tools are exposed natively and execute through Composio", async () => {
  clearComposioTools();
  registerToolkitTools("gmail", await fetchToolkitTools("comp_test", "gmail"));
  const spec = toolSpecs({ vision: false }).find((item) => item.function.name === "GMAIL_SEND_EMAIL");
  assert.ok(spec);
  assert.equal(spec.function.parameters.type, "object");

  const execution = await executeTool(
    "GMAIL_SEND_EMAIL",
    "call_1",
    JSON.stringify({ to: "user@example.com" }),
    ctx(),
  );
  assert.equal(execution.result.isError, undefined);
  assert.match(execution.result.output, /GMAIL_SEND_EMAIL/);
  assert.match(execution.result.output, /user@example.com/);
});
