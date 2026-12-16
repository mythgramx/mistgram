import { createHash } from "node:crypto";
import { datadir } from "../datadir/index.ts";
import { publish } from "../session/bus.ts";
import type { ToolSpec } from "../providers/types.ts";
import { mapLimit } from "../util/async.ts";
import { createLogger } from "../util/logger.ts";
import { McpClient, formatToolResult } from "./client.ts";
import { HttpTransport } from "./http.ts";
import { authHeadersFor, beginOAuth, refreshAccessToken } from "./oauth.ts";
import { StdioTransport } from "./stdio.ts";
import {
  listAllTools,
  listServers,
  listTools,
  readSettings,
  replaceTools,
  setServerStatus,
  setToolEnabled,
  getServer,
  deleteServer as deleteServerRow,
  type UpdateServerPatch,
  updateServer,
} from "./store.ts";
import {
  McpAuthError,
  type McpServerRecord,
  type McpServerView,
  type McpToolInfo,
  type McpToolRecord,
} from "./types.ts";

const log = createLogger("mcp");
const TOOL_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const NOTIFICATION_DEBOUNCE_MS = 600;

interface LiveServer {
  serverId: string;
  client: McpClient;
}

export interface RegisteredMcpTool {
  serverId: string;
  server: McpServerRecord;
  tool: McpToolRecord;
  spec: ToolSpec;
}

const live = new Map<string, LiveServer>();
const connecting = new Map<string, Promise<ConnectResult>>();
const registry = new Map<string, RegisteredMcpTool>();
const refreshTimers = new Map<string, NodeJS.Timeout>();

export interface ConnectResult {
  server: McpServerRecord;
  connected: boolean;
  needsAuth?: boolean;
  authUrl?: string;
  error?: string;
}

export function mcpStorePath(): string {
  return datadir.databaseFile;
}

function sanitizeName(value: string): string {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "");
  return cleaned || "tool";
}

function shortHash(value: string): string {
  return createHash("sha1").update(value).digest("hex").slice(0, 6);
}

function fitName(value: string): string {
  if (value.length <= 64) return value;
  return `${value.slice(0, 57)}_${shortHash(value)}`;
}

/** Stable, model-safe tool names: `<server>__<tool>`, unique across every server. */
export function assignExposedNames(
  server: McpServerRecord,
  tools: McpToolInfo[],
  taken: Set<string>,
): Map<string, string> {
  const serverSlug = sanitizeName(server.name).slice(0, 24) || "mcp";
  const out = new Map<string, string>();
  for (const tool of tools) {
    if (!tool.name) continue;
    const base = fitName(`${serverSlug}__${sanitizeName(tool.name)}`);
    let candidate = base;
    let counter = 2;
    while (taken.has(candidate)) {
      candidate = fitName(`${serverSlug}__${sanitizeName(tool.name)}_${counter++}`);
    }
    taken.add(candidate);
    out.set(tool.name, candidate);
  }
  return out;
}

function specFor(server: McpServerRecord, tool: McpToolRecord): ToolSpec {
  const description = tool.description?.trim()
    ? `${tool.description.trim()}\n\n(MCP server: ${server.name})`
    : `Tool "${tool.name}" from the MCP server ${server.name}.`;
  const schema =
    tool.inputSchema && typeof tool.inputSchema === "object" && Object.keys(tool.inputSchema).length
      ? tool.inputSchema
      : { type: "object", properties: {} };
  return {
    type: "function",
    function: {
      name: tool.exposedName,
      description: description.slice(0, 4000),
      parameters: schema,
    },
  };
}

function broadcast(): void {
  publish({ type: "mcp" });
}

/** Let routes announce a change that does not touch connections (e.g. the sub-agent switch). */
export function notifyMcpChange(): void {
  broadcast();
}

/** Rebuild the in-memory tool registry from SQLite. Called after every mutation. */
export async function rebuildRegistry(): Promise<void> {
  const [servers, tools] = await Promise.all([listServers(), listAllTools()]);
  const byId = new Map(servers.map((server) => [server.id, server]));
  registry.clear();
  for (const tool of tools) {
    const server = byId.get(tool.serverId);
    if (!server) continue;
    if (!server.enabled || server.status !== "connected") continue;
    if (!tool.enabled) continue;
    if (!TOOL_NAME_RE.test(tool.exposedName)) continue;
    registry.set(tool.exposedName, { serverId: server.id, server, tool, spec: specFor(server, tool) });
  }
}

export function mcpToolSpecs(allowedServers?: Set<string> | null): ToolSpec[] {
  const out: ToolSpec[] = [];
  for (const entry of registry.values()) {
    if (allowedServers && !allowedServers.has(entry.serverId)) continue;
    out.push(entry.spec);
  }
  return out;
}

export function mcpToolNames(allowedServers?: Set<string> | null): string[] {
  const out: string[] = [];
  for (const entry of registry.values()) {
    if (allowedServers && !allowedServers.has(entry.serverId)) continue;
    out.push(entry.tool.exposedName);
  }
  return out;
}

export function isMcpTool(name: string): boolean {
  return registry.has(name);
}

export function mcpToolCount(): number {
  return registry.size;
}

async function closeLive(serverId: string): Promise<void> {
  const entry = live.get(serverId);
  if (!entry) return;
  live.delete(serverId);
  try {
    await entry.client.close();
  } catch {
    // the transport is already gone
  }
}

function scheduleRefresh(serverId: string): void {
  const existing = refreshTimers.get(serverId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    refreshTimers.delete(serverId);
    refreshServerTools(serverId).catch((err) =>
      log.warn(`tool refresh failed for ${serverId}: ${(err as Error).message}`),
    );
  }, NOTIFICATION_DEBOUNCE_MS);
  timer.unref?.();
  refreshTimers.set(serverId, timer);
}

async function buildTransport(server: McpServerRecord): Promise<StdioTransport | HttpTransport> {
  const onNotification = (method: string) => {
    if (method === "notifications/tools/list_changed") scheduleRefresh(server.id);
  };
  const onClose = (reason: string) => {
    if (!live.has(server.id)) return;
    live.delete(server.id);
    log.warn(`connection to ${server.name} closed: ${reason}`);
    void setServerStatus(server.id, "error", { statusMessage: reason })
      .then(rebuildRegistry)
      .then(broadcast)
      .catch(() => {});
  };

  if (server.kind === "local") {
    if (!server.command) throw new Error("This local MCP server has no command. Edit it and add one.");
    return new StdioTransport(server.command, server.args, {
      env: server.env,
      cwd: server.cwd ?? null,
      onNotification,
      onClose,
    });
  }

  if (!server.url) throw new Error("This remote MCP server has no URL. Edit it and add one.");
  return new HttpTransport({
    url: server.url,
    authHeaders: () => authHeadersFor(server.id),
    onUnauthorized: async () => {
      const refreshed = await refreshAccessToken(server.id);
      return refreshed ? authHeadersFor(server.id) : null;
    },
    onNotification,
    onClose,
  });
}

async function syncTools(server: McpServerRecord, client: McpClient): Promise<McpToolRecord[]> {
  const tools = await client.listTools();
  const taken = new Set<string>();
  for (const serverId of live.keys()) {
    if (serverId === server.id) continue;
    for (const tool of await listTools(serverId)) taken.add(tool.exposedName);
  }
  const exposed = assignExposedNames(server, tools, taken);
  await replaceTools(server.id, tools, exposed);
  return listTools(server.id);
}

async function doConnect(server: McpServerRecord, redirectUri: string | null): Promise<ConnectResult> {
  await closeLive(server.id);
  await setServerStatus(server.id, "connecting", { statusMessage: null });
  broadcast();

  let transport: StdioTransport | HttpTransport | null = null;
  try {
    transport = await buildTransport(server);
    const client = new McpClient(transport);
    const info = await client.initialize();
    live.set(server.id, { serverId: server.id, client });
    const tools = await syncTools(server, client);
    await setServerStatus(server.id, "connected", {
      statusMessage: null,
      serverName: info.serverInfo?.name ?? null,
      serverVersion: info.serverInfo?.version ?? null,
      protocolVersion: info.protocolVersion,
      instructions: info.instructions ?? null,
      toolCount: tools.length,
      connectedAt: Date.now(),
    });
    await rebuildRegistry();
    broadcast();
    const fresh = (await getServer(server.id)) ?? server;
    log.info(`${server.name} connected with ${tools.length} tools`);
    return { server: fresh, connected: true };
  } catch (err) {
    await transport?.close().catch(() => {});
    const message = (err as Error).message;

    if (err instanceof McpAuthError && server.kind === "remote") {
      if (server.authType === "oauth" && redirectUri) {
        try {
          const auth = await beginOAuth(server, redirectUri, err.wwwAuthenticate);
          await setServerStatus(server.id, "needs_auth", {
            statusMessage: "Waiting for authorization in the browser.",
          });
          await rebuildRegistry();
          broadcast();
          const fresh = (await getServer(server.id)) ?? server;
          return { server: fresh, connected: false, needsAuth: true, authUrl: auth.url };
        } catch (authErr) {
          const authMessage = (authErr as Error).message;
          await setServerStatus(server.id, "error", { statusMessage: authMessage });
          await rebuildRegistry();
          broadcast();
          return { server: (await getServer(server.id)) ?? server, connected: false, error: authMessage };
        }
      }
      const hint =
        server.authType === "oauth"
          ? "Start the connection from the MCP page so Mistgram can open the authorization flow."
          : "This server requires authentication. Edit it and switch the authentication method to OAuth.";
      await setServerStatus(server.id, "error", { statusMessage: `${message} ${hint}`.trim() });
      await rebuildRegistry();
      broadcast();
      return { server: (await getServer(server.id)) ?? server, connected: false, error: `${message} ${hint}`.trim() };
    }

    await setServerStatus(server.id, "error", { statusMessage: message });
    await rebuildRegistry();
    broadcast();
    log.warn(`${server.name} failed to connect: ${message}`);
    return { server: (await getServer(server.id)) ?? server, connected: false, error: message };
  }
}

/**
 * Connect one server. Concurrent callers share the same in-flight attempt, so a
 * page reload plus an agent tool call cannot spawn two processes.
 */
export function connectServer(
  serverId: string,
  options: { redirectUri?: string | null } = {},
): Promise<ConnectResult> {
  const existing = connecting.get(serverId);
  if (existing) return existing;
  const run = (async (): Promise<ConnectResult> => {
    const server = await getServer(serverId);
    if (!server) throw new Error("MCP server not found.");
    return doConnect(server, options.redirectUri ?? null);
  })().finally(() => connecting.delete(serverId));
  connecting.set(serverId, run);
  return run;
}

export async function disconnectServer(serverId: string): Promise<void> {
  const timer = refreshTimers.get(serverId);
  if (timer) {
    clearTimeout(timer);
    refreshTimers.delete(serverId);
  }
  await closeLive(serverId);
  await setServerStatus(serverId, "disconnected", { statusMessage: null, connectedAt: null });
  await rebuildRegistry();
  broadcast();
}

export async function refreshServerTools(serverId: string): Promise<McpServerRecord> {
  const server = await getServer(serverId);
  if (!server) throw new Error("MCP server not found.");
  const entry = live.get(serverId);
  if (!entry) {
    const result = await connectServer(serverId);
    if (!result.connected) throw new Error(result.error ?? "Could not connect to the MCP server.");
    return result.server;
  }
  const tools = await syncTools(server, entry.client);
  await setServerStatus(serverId, "connected", { toolCount: tools.length });
  await rebuildRegistry();
  broadcast();
  return (await getServer(serverId)) ?? server;
}

/** Reconnect a server that is enabled but not currently connected (e.g. after a restart). */
async function ensureLive(serverId: string): Promise<LiveServer> {
  const entry = live.get(serverId);
  if (entry) return entry;
  const result = await connectServer(serverId);
  const next = live.get(serverId);
  if (!result.connected || !next) {
    throw new Error(result.error ?? "Could not connect to the MCP server.");
  }
  return next;
}

export interface McpToolContext {
  signal?: AbortSignal;
  onImages?: (images: string[]) => void;
  /** Sub-agents only see servers their allow-list grants; enforced here too. */
  allowedServers?: Set<string> | null;
}

export async function executeMcpTool(
  exposedName: string,
  args: Record<string, unknown>,
  ctx: McpToolContext = {},
): Promise<string> {
  const entry = registry.get(exposedName);
  if (!entry) throw new Error(`Unknown MCP tool: ${exposedName}`);
  if (ctx.allowedServers && !ctx.allowedServers.has(entry.serverId)) {
    throw new Error(`The MCP server ${entry.server.name} is not available to this agent.`);
  }
  const connection = await ensureLive(entry.serverId);
  const result = await connection.client.callTool(entry.tool.name, args, ctx.signal);
  const formatted = formatToolResult(result);
  if (formatted.images.length && ctx.onImages) ctx.onImages(formatted.images);
  if (formatted.isError) throw new Error(formatted.text);
  return formatted.text;
}

export async function setMcpToolEnabled(
  serverId: string,
  toolName: string,
  enabled: boolean,
): Promise<McpToolRecord | undefined> {
  const tool = await setToolEnabled(serverId, toolName, enabled);
  await rebuildRegistry();
  broadcast();
  return tool;
}

export async function updateMcpServer(id: string, patch: UpdateServerPatch): Promise<McpServerRecord> {
  const before = await getServer(id);
  const next = await updateServer(id, patch);
  const connectionChanged =
    before &&
    (before.url !== next.url ||
      before.authType !== next.authType ||
      before.command !== next.command ||
      JSON.stringify(before.args) !== JSON.stringify(next.args) ||
      JSON.stringify(before.env) !== JSON.stringify(next.env));
  if (connectionChanged && live.has(id)) await disconnectServer(id);
  if (!next.enabled && live.has(id)) await disconnectServer(id);
  await rebuildRegistry();
  broadcast();
  return next;
}

export async function removeMcpServer(id: string): Promise<void> {
  await closeLive(id);
  await deleteServerRow(id);
  await rebuildRegistry();
  broadcast();
}

export async function getMcpServerView(id: string): Promise<McpServerView | undefined> {
  const server = await getServer(id);
  if (!server) return undefined;
  const tools = await listTools(id);
  return { ...server, tools, enabledToolCount: tools.filter((tool) => tool.enabled).length };
}

export async function listMcpServerViews(): Promise<McpServerView[]> {
  const [servers, tools] = await Promise.all([listServers(), listAllTools()]);
  return servers.map((server) => {
    const owned = tools.filter((tool) => tool.serverId === server.id);
    return { ...server, tools: owned, enabledToolCount: owned.filter((tool) => tool.enabled).length };
  });
}

/** Servers a sub-agent may use: global switch, per-server switch, enabled and connected. */
export async function mcpSubAgentServerIds(): Promise<Set<string>> {
  const settings = await readSettings();
  if (!settings.subAgentAccess) return new Set();
  const servers = await listServers();
  return new Set(
    servers
      .filter((server) => server.enabled && server.allowSubAgents && server.status === "connected")
      .map((server) => server.id),
  );
}

/** Connect every enabled server in the background; failures stay visible on the card. */
export async function refreshAllConnections(): Promise<void> {
  await rebuildRegistry();
  const servers = await listServers();
  const enabled = servers.filter((server) => server.enabled);
  await mapLimit(enabled, 3, async (server) => {
    try {
      await connectServer(server.id);
    } catch (err) {
      log.warn(`${server.name} not connected: ${(err as Error).message}`);
    }
  });
}

/** Close every transport on shutdown so no child process outlives the server. */
export async function shutdownMcp(): Promise<void> {
  for (const timer of refreshTimers.values()) clearTimeout(timer);
  refreshTimers.clear();
  await Promise.all([...live.keys()].map((id) => closeLive(id)));
  registry.clear();
}
