import { Router, type Request } from "express";
import { parseLocalConfig } from "../../mcp/config.ts";
import {
  connectServer,
  disconnectServer,
  getMcpServerView,
  listMcpServerViews,
  mcpStorePath,
  notifyMcpChange,
  refreshServerTools,
  removeMcpServer,
  setMcpToolEnabled,
  updateMcpServer,
} from "../../mcp/manager.ts";
import { completeOAuth } from "../../mcp/oauth.ts";
import {
  createServer,
  readSettings,
  saveSettings,
  type CreateServerInput,
  type UpdateServerPatch,
} from "../../mcp/store.ts";
import type { McpServerKind } from "../../mcp/types.ts";

export const mcpRouter = Router();

function publicBaseUrl(req: Request): string {
  const header = (name: string): string | null => {
    const value = req.headers[name];
    if (Array.isArray(value)) return value[0] ?? null;
    return typeof value === "string" ? value.split(",")[0].trim() : null;
  };
  const proto = header("x-forwarded-proto") || req.protocol || "http";
  const host = header("x-forwarded-host") || req.get("host") || `127.0.0.1:${process.env.PORT ?? 1000}`;
  return `${proto}://${host}`;
}

function callbackUrl(req: Request): string {
  return `${publicBaseUrl(req)}/api/mcp/oauth/callback`;
}

function body(req: Request): Record<string, unknown> {
  const value = req.body;
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function boolField(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${field} must be true or false.`);
  return value;
}

async function statusPayload() {
  const [servers, settings] = await Promise.all([listMcpServerViews(), readSettings()]);
  const tools = servers.reduce((total, server) => total + server.tools.length, 0);
  return {
    servers,
    settings,
    counts: {
      total: servers.length,
      connected: servers.filter((server) => server.status === "connected").length,
      remote: servers.filter((server) => server.kind === "remote").length,
      local: servers.filter((server) => server.kind === "local").length,
      tools,
      enabledTools: servers.reduce((total, server) => total + server.enabledToolCount, 0),
    },
    storeFile: mcpStorePath(),
  };
}

mcpRouter.get("/", async (_req, res, next) => {
  try {
    res.json(await statusPayload());
  } catch (err) {
    next(err);
  }
});

mcpRouter.post("/", async (req, res, next) => {
  try {
    const input = body(req);
    const kind = String(input.kind ?? "").trim() as McpServerKind;
    if (kind !== "remote" && kind !== "local") {
      return res.status(400).json({ error: 'Choose a server type: "remote" or "local".' });
    }
    let create: CreateServerInput;
    if (kind === "local") {
      const config = parseLocalConfig(input.mcpConfig ?? input.mcpconfig_json);
      create = {
        kind,
        name: String(input.name ?? ""),
        description: String(input.description ?? ""),
        command: config.command,
        args: config.args,
        env: config.env,
        cwd: config.cwd,
        configJson: config.raw,
      };
    } else {
      create = {
        kind,
        name: String(input.name ?? ""),
        description: String(input.description ?? ""),
        url: String(input.url ?? ""),
        authType: input.authType === "no_auth" ? "no_auth" : "oauth",
      };
    }
    const server = await createServer(create);
    const result = await connectServer(server.id, { redirectUri: callbackUrl(req) });
    const view = await getMcpServerView(server.id);
    res.status(201).json({
      server: view,
      connected: result.connected,
      needsAuth: Boolean(result.needsAuth),
      authUrl: result.authUrl ?? null,
      error: result.error ?? null,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

mcpRouter.get("/settings", async (_req, res, next) => {
  try {
    res.json({ settings: await readSettings() });
  } catch (err) {
    next(err);
  }
});

mcpRouter.put("/settings", async (req, res, next) => {
  try {
    const input = body(req);
    if (!("subAgentAccess" in input)) {
      return res.status(400).json({ error: "subAgentAccess is required." });
    }
    const settings = await saveSettings({ subAgentAccess: boolField(input.subAgentAccess, "subAgentAccess") });
    notifyMcpChange();
    res.json({ settings });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

mcpRouter.get("/oauth/callback", async (req, res) => {
  const state = String(req.query.state ?? "");
  const code = String(req.query.code ?? "");
  const oauthError = req.query.error ? String(req.query.error_description ?? req.query.error) : "";
  const page = (title: string, message: string, ok: boolean) =>
    res
      .status(ok ? 200 : 400)
      .type("html")
      .send(callbackPage(title, message, ok));

  if (oauthError) {
    page("Authorization failed", escapeHtml(oauthError), false);
    return;
  }
  if (!code || !state) {
    page("Authorization failed", "The authorization response is missing its code or state.", false);
    return;
  }
  try {
    const { serverId } = await completeOAuth(code, state);
    const result = await connectServer(serverId);
    if (result.connected) {
      page("MCP server connected", "You can close this tab and return to Mistgram.", true);
      return;
    }
    page("Authorization saved", result.error ?? "Mistgram could not load the server's tools yet.", false);
  } catch (err) {
    page("Authorization failed", escapeHtml((err as Error).message), false);
  }
});

mcpRouter.get("/:id", async (req, res, next) => {
  try {
    const view = await getMcpServerView(String(req.params.id));
    if (!view) return res.status(404).json({ error: "MCP server not found." });
    res.json({ server: view });
  } catch (err) {
    next(err);
  }
});

mcpRouter.patch("/:id", async (req, res) => {
  const id = String(req.params.id);
  try {
    const input = body(req);
    const patch: UpdateServerPatch = {};
    if ("name" in input) patch.name = String(input.name ?? "");
    if ("description" in input) patch.description = String(input.description ?? "");
    if ("url" in input) patch.url = String(input.url ?? "");
    if ("authType" in input) {
      patch.authType = input.authType === "no_auth" ? "no_auth" : "oauth";
    }
    if ("mcpConfig" in input) {
      const config = parseLocalConfig(input.mcpConfig);
      patch.command = config.command;
      patch.args = config.args;
      patch.env = config.env;
      patch.cwd = config.cwd;
      patch.configJson = config.raw;
    }
    if ("enabled" in input) patch.enabled = boolField(input.enabled, "enabled");
    if ("allowSubAgents" in input) patch.allowSubAgents = boolField(input.allowSubAgents, "allowSubAgents");
    const server = await updateMcpServer(id, patch);
    if (server.enabled && server.status !== "connected") {
      await connectServer(id, { redirectUri: callbackUrl(req) }).catch(() => {});
    }
    res.json({ server: await getMcpServerView(id) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

mcpRouter.delete("/:id", async (req, res, next) => {
  try {
    await removeMcpServer(String(req.params.id));
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

mcpRouter.post("/:id/connect", async (req, res) => {
  try {
    const id = String(req.params.id);
    const result = await connectServer(id, { redirectUri: callbackUrl(req) });
    res.json({
      server: await getMcpServerView(id),
      connected: result.connected,
      needsAuth: Boolean(result.needsAuth),
      authUrl: result.authUrl ?? null,
      error: result.error ?? null,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

mcpRouter.post("/:id/disconnect", async (req, res, next) => {
  try {
    const id = String(req.params.id);
    await disconnectServer(id);
    res.json({ server: await getMcpServerView(id) });
  } catch (err) {
    next(err);
  }
});

mcpRouter.post("/:id/refresh", async (req, res) => {
  try {
    const id = String(req.params.id);
    await refreshServerTools(id);
    res.json({ server: await getMcpServerView(id) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

mcpRouter.get("/:id/status", async (req, res, next) => {
  try {
    const view = await getMcpServerView(String(req.params.id));
    if (!view) return res.status(404).json({ error: "MCP server not found." });
    res.json({
      id: view.id,
      status: view.status,
      statusMessage: view.statusMessage,
      connected: view.status === "connected",
      toolCount: view.toolCount,
      enabledToolCount: view.enabledToolCount,
    });
  } catch (err) {
    next(err);
  }
});

mcpRouter.patch("/:id/tools/:tool", async (req, res) => {
  try {
    const id = String(req.params.id);
    const toolName = String(req.params.tool);
    const input = body(req);
    const tool = await setMcpToolEnabled(id, toolName, boolField(input.enabled, "enabled"));
    if (!tool) return res.status(404).json({ error: "MCP tool not found." });
    res.json({ tool, server: await getMcpServerView(id) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function callbackPage(title: string, message: string, ok: boolean): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#000; color:#ededed;
         font-family:Geist, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  .card { width:min(420px, calc(100vw - 48px)); padding:32px; border:1px solid #1f1f1f; border-radius:14px; background:#0a0a0a; }
  .dot { width:8px; height:8px; border-radius:50%; background:${ok ? "#3fb950" : "#f85149"}; margin-bottom:18px; }
  h1 { margin:0 0 10px; font-size:18px; font-weight:600; letter-spacing:-0.01em; }
  p { margin:0; color:#a1a1a1; font-size:14px; line-height:1.55; }
  a { display:inline-block; margin-top:22px; padding:9px 14px; border-radius:8px; background:#ededed; color:#000;
      text-decoration:none; font-size:13px; font-weight:500; }
</style>
</head>
<body>
  <main class="card">
    <div class="dot" aria-hidden="true"></div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <a href="/mcp">Back to MCP</a>
  </main>
</body>
</html>`;
}
