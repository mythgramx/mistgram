import { db } from "../db/index.ts";
import { newId } from "../util/ids.ts";
import type {
  McpAuthType,
  McpOAuthRecord,
  McpServerKind,
  McpServerRecord,
  McpSettings,
  McpStatus,
  McpToolInfo,
  McpToolRecord,
} from "./types.ts";

interface ServerRow {
  id: string;
  name: string;
  description: string;
  kind: string;
  url: string | null;
  auth_type: string | null;
  command: string | null;
  args: string | null;
  env: string | null;
  cwd: string | null;
  config_json: string | null;
  enabled: number;
  allow_sub_agents: number;
  status: string;
  status_message: string | null;
  server_name: string | null;
  server_version: string | null;
  protocol_version: string | null;
  instructions: string | null;
  logo_url: string | null;
  tool_count: number;
  created_at: number;
  updated_at: number;
  connected_at: number | null;
}

interface ToolRow {
  server_id: string;
  name: string;
  exposed_name: string;
  title: string | null;
  description: string;
  input_schema: string;
  enabled: number;
  updated_at: number;
}

interface OAuthRow {
  server_id: string;
  authorization_server: string | null;
  authorization_endpoint: string | null;
  token_endpoint: string | null;
  registration_endpoint: string | null;
  client_id: string | null;
  client_secret: string | null;
  scope: string | null;
  resource: string | null;
  access_token: string | null;
  refresh_token: string | null;
  token_type: string | null;
  expires_at: number | null;
  updated_at: number;
}

const KINDS: McpServerKind[] = ["remote", "local"];
const AUTH_TYPES: McpAuthType[] = ["no_auth", "oauth"];
const STATUSES: McpStatus[] = ["disconnected", "connecting", "connected", "error", "needs_auth"];

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function serverFromRow(row: ServerRow): McpServerRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? "",
    kind: (KINDS.includes(row.kind as McpServerKind) ? row.kind : "remote") as McpServerKind,
    url: row.url,
    authType: (row.auth_type && AUTH_TYPES.includes(row.auth_type as McpAuthType)
      ? row.auth_type
      : null) as McpAuthType | null,
    command: row.command,
    args: parseJson<string[]>(row.args, []),
    env: parseJson<Record<string, string>>(row.env, {}),
    cwd: row.cwd,
    configJson: row.config_json,
    enabled: row.enabled === 1,
    allowSubAgents: row.allow_sub_agents === 1,
    status: (STATUSES.includes(row.status as McpStatus) ? row.status : "disconnected") as McpStatus,
    statusMessage: row.status_message,
    serverName: row.server_name,
    serverVersion: row.server_version,
    protocolVersion: row.protocol_version,
    instructions: row.instructions,
    logoUrl: row.logo_url,
    toolCount: row.tool_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    connectedAt: row.connected_at,
  };
}

function toolFromRow(row: ToolRow): McpToolRecord {
  return {
    serverId: row.server_id,
    name: row.name,
    exposedName: row.exposed_name,
    title: row.title,
    description: row.description ?? "",
    inputSchema: parseJson<Record<string, unknown>>(row.input_schema, { type: "object", properties: {} }),
    enabled: row.enabled === 1,
    updatedAt: row.updated_at,
  };
}

function oauthFromRow(row: OAuthRow): McpOAuthRecord {
  return {
    serverId: row.server_id,
    authorizationServer: row.authorization_server,
    authorizationEndpoint: row.authorization_endpoint,
    tokenEndpoint: row.token_endpoint,
    registrationEndpoint: row.registration_endpoint,
    clientId: row.client_id,
    clientSecret: row.client_secret,
    scope: row.scope,
    resource: row.resource,
    accessToken: row.access_token,
    refreshToken: row.refresh_token,
    tokenType: row.token_type,
    expiresAt: row.expires_at,
    updatedAt: row.updated_at,
  };
}

// ---- servers -------------------------------------------------------------

export async function listServers(): Promise<McpServerRecord[]> {
  const rows = await db.all<ServerRow>("SELECT * FROM mcp_servers ORDER BY created_at ASC");
  return rows.map(serverFromRow);
}

export async function getServer(id: string): Promise<McpServerRecord | undefined> {
  const row = await db.get<ServerRow>("SELECT * FROM mcp_servers WHERE id = ?", [id]);
  return row ? serverFromRow(row) : undefined;
}

export interface CreateServerInput {
  name: string;
  description: string;
  kind: McpServerKind;
  url?: string | null;
  authType?: McpAuthType | null;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string | null;
  configJson?: string | null;
  logoUrl?: string | null;
}

export function normalizeName(value: unknown): string {
  const name = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!name) throw new Error("Give the MCP server a name.");
  if (name.length > 120) throw new Error("The MCP server name must be 120 characters or fewer.");
  return name;
}

export function normalizeDescription(value: unknown): string {
  const description = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!description) throw new Error("Add a short description so the agent knows what this server is for.");
  if (description.length > 2000) throw new Error("The description must be 2000 characters or fewer.");
  return description;
}

export function normalizeRemoteUrl(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) throw new Error("Enter the remote MCP server URL.");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("The MCP server URL must be a valid http:// or https:// URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("The MCP server URL must use http:// or https://.");
  }
  if (text.length > 2000) throw new Error("The MCP server URL is too long.");
  return text;
}

export function normalizeAuthType(value: unknown): McpAuthType {
  if (value === "no_auth" || value === "oauth") return value;
  throw new Error('Choose an authentication method: "oauth" or "no_auth".');
}

export async function createServer(input: CreateServerInput): Promise<McpServerRecord> {
  if (!KINDS.includes(input.kind)) throw new Error('The server kind must be "remote" or "local".');
  const name = normalizeName(input.name);
  const description = normalizeDescription(input.description);
  const id = newId("mcp");
  const now = Date.now();
  const isRemote = input.kind === "remote";
  const url = isRemote ? normalizeRemoteUrl(input.url) : null;
  const authType = isRemote ? normalizeAuthType(input.authType ?? "oauth") : null;
  await db.exec(
    `INSERT INTO mcp_servers(
       id, name, description, kind, url, auth_type, command, args, env, cwd, config_json,
       enabled, allow_sub_agents, status, status_message, logo_url,
       created_at, updated_at, connected_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,0,'disconnected',NULL,?,?,?,NULL)`,
    [
      id,
      name,
      description,
      input.kind,
      url,
      authType,
      isRemote ? null : (input.command ?? null),
      isRemote ? null : JSON.stringify(input.args ?? []),
      isRemote ? null : JSON.stringify(input.env ?? {}),
      isRemote ? null : (input.cwd ?? null),
      isRemote ? null : (input.configJson ?? null),
      isRemote ? remoteLogo(input.url ?? "") : null,
      now,
      now,
    ],
  );
  const created = await getServer(id);
  if (!created) throw new Error("Could not save the MCP server.");
  return created;
}

/** Remote servers show their own favicon; the UI falls back to initials. */
export function remoteLogo(url: string): string | null {
  try {
    const host = new URL(url).hostname;
    return host ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128` : null;
  } catch {
    return null;
  }
}

export interface UpdateServerPatch {
  name?: string;
  description?: string;
  url?: string;
  authType?: McpAuthType;
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string | null;
  configJson?: string | null;
  enabled?: boolean;
  allowSubAgents?: boolean;
}

export async function updateServer(id: string, patch: UpdateServerPatch): Promise<McpServerRecord> {
  const current = await getServer(id);
  if (!current) throw new Error("MCP server not found.");
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.name !== undefined) {
    sets.push("name = ?");
    params.push(normalizeName(patch.name));
  }
  if (patch.description !== undefined) {
    sets.push("description = ?");
    params.push(normalizeDescription(patch.description));
  }
  if (patch.url !== undefined && current.kind === "remote") {
    sets.push("url = ?", "logo_url = ?");
    params.push(normalizeRemoteUrl(patch.url), remoteLogo(patch.url));
  }
  if (patch.authType !== undefined && current.kind === "remote") {
    sets.push("auth_type = ?");
    params.push(normalizeAuthType(patch.authType));
  }
  if (patch.command !== undefined && current.kind === "local") {
    sets.push("command = ?");
    params.push(patch.command);
  }
  if (patch.args !== undefined && current.kind === "local") {
    sets.push("args = ?");
    params.push(JSON.stringify(patch.args));
  }
  if (patch.env !== undefined && current.kind === "local") {
    sets.push("env = ?");
    params.push(JSON.stringify(patch.env));
  }
  if (patch.cwd !== undefined && current.kind === "local") {
    sets.push("cwd = ?");
    params.push(patch.cwd);
  }
  if (patch.configJson !== undefined && current.kind === "local") {
    sets.push("config_json = ?");
    params.push(patch.configJson);
  }
  if (patch.enabled !== undefined) {
    sets.push("enabled = ?");
    params.push(patch.enabled ? 1 : 0);
  }
  if (patch.allowSubAgents !== undefined) {
    sets.push("allow_sub_agents = ?");
    params.push(patch.allowSubAgents ? 1 : 0);
  }
  if (!sets.length) return current;
  sets.push("updated_at = ?");
  params.push(Date.now(), id);
  await db.exec(`UPDATE mcp_servers SET ${sets.join(", ")} WHERE id = ?`, params);
  const next = await getServer(id);
  if (!next) throw new Error("MCP server not found.");
  return next;
}

export async function setServerStatus(
  id: string,
  status: McpStatus,
  patch: {
    statusMessage?: string | null;
    serverName?: string | null;
    serverVersion?: string | null;
    protocolVersion?: string | null;
    instructions?: string | null;
    toolCount?: number;
    connectedAt?: number | null;
  } = {},
): Promise<void> {
  const sets = ["status = ?", "status_message = ?", "updated_at = ?"];
  const params: unknown[] = [
    status,
    patch.statusMessage ?? null,
    Date.now(),
  ];
  if (patch.serverName !== undefined) {
    sets.push("server_name = ?");
    params.push(patch.serverName);
  }
  if (patch.serverVersion !== undefined) {
    sets.push("server_version = ?");
    params.push(patch.serverVersion);
  }
  if (patch.protocolVersion !== undefined) {
    sets.push("protocol_version = ?");
    params.push(patch.protocolVersion);
  }
  if (patch.instructions !== undefined) {
    sets.push("instructions = ?");
    params.push(patch.instructions);
  }
  if (patch.toolCount !== undefined) {
    sets.push("tool_count = ?");
    params.push(patch.toolCount);
  }
  if (patch.connectedAt !== undefined) {
    sets.push("connected_at = ?");
    params.push(patch.connectedAt);
  }
  params.push(id);
  await db.exec(`UPDATE mcp_servers SET ${sets.join(", ")} WHERE id = ?`, params);
}

export async function deleteServer(id: string): Promise<void> {
  await db.execMany([
    { sql: "DELETE FROM mcp_tools WHERE server_id = ?", params: [id] },
    { sql: "DELETE FROM mcp_oauth WHERE server_id = ?", params: [id] },
    { sql: "DELETE FROM mcp_servers WHERE id = ?", params: [id] },
  ]);
}

// ---- tools ---------------------------------------------------------------

export async function listTools(serverId: string): Promise<McpToolRecord[]> {
  const rows = await db.all<ToolRow>(
    "SELECT * FROM mcp_tools WHERE server_id = ? ORDER BY name ASC",
    [serverId],
  );
  return rows.map(toolFromRow);
}

export async function listAllTools(): Promise<McpToolRecord[]> {
  const rows = await db.all<ToolRow>("SELECT * FROM mcp_tools ORDER BY server_id ASC, name ASC");
  return rows.map(toolFromRow);
}

/**
 * Replace the tool list for one server. Tools that already existed keep their
 * enabled flag, so a reconnect never silently re-enables a tool the user turned off.
 */
export async function replaceTools(serverId: string, tools: McpToolInfo[], exposedNames: Map<string, string>): Promise<void> {
  const existing = new Map((await listTools(serverId)).map((tool) => [tool.name, tool]));
  const now = Date.now();
  const statements: { sql: string; params?: unknown[] }[] = [
    { sql: "DELETE FROM mcp_tools WHERE server_id = ?", params: [serverId] },
  ];
  for (const tool of tools) {
    if (!tool.name) continue;
    const previous = existing.get(tool.name);
    statements.push({
      sql: `INSERT INTO mcp_tools(server_id, name, exposed_name, title, description, input_schema, enabled, updated_at)
            VALUES (?,?,?,?,?,?,?,?)`,
      params: [
        serverId,
        tool.name,
        exposedNames.get(tool.name) ?? tool.name,
        tool.title ?? null,
        tool.description ?? "",
        JSON.stringify(tool.inputSchema ?? { type: "object", properties: {} }),
        previous ? (previous.enabled ? 1 : 0) : 1,
        now,
      ],
    });
  }
  await db.execMany(statements);
  await db.exec("UPDATE mcp_servers SET tool_count = ?, updated_at = ? WHERE id = ?", [
    tools.filter((tool) => Boolean(tool.name)).length,
    now,
    serverId,
  ]);
}

export async function setToolEnabled(serverId: string, name: string, enabled: boolean): Promise<McpToolRecord | undefined> {
  await db.exec("UPDATE mcp_tools SET enabled = ?, updated_at = ? WHERE server_id = ? AND name = ?", [
    enabled ? 1 : 0,
    Date.now(),
    serverId,
    name,
  ]);
  const rows = await db.all<ToolRow>("SELECT * FROM mcp_tools WHERE server_id = ? AND name = ?", [serverId, name]);
  return rows[0] ? toolFromRow(rows[0]) : undefined;
}

export async function setAllToolsEnabled(serverId: string, enabled: boolean): Promise<void> {
  await db.exec("UPDATE mcp_tools SET enabled = ?, updated_at = ? WHERE server_id = ?", [
    enabled ? 1 : 0,
    Date.now(),
    serverId,
  ]);
}

export async function clearTools(serverId: string): Promise<void> {
  await db.execMany([
    { sql: "DELETE FROM mcp_tools WHERE server_id = ?", params: [serverId] },
    { sql: "UPDATE mcp_servers SET tool_count = 0, updated_at = ? WHERE id = ?", params: [Date.now(), serverId] },
  ]);
}

// ---- oauth ---------------------------------------------------------------

export async function getOAuth(serverId: string): Promise<McpOAuthRecord | undefined> {
  const row = await db.get<OAuthRow>("SELECT * FROM mcp_oauth WHERE server_id = ?", [serverId]);
  return row ? oauthFromRow(row) : undefined;
}

export async function saveOAuth(record: McpOAuthRecord): Promise<void> {
  await db.exec(
    `INSERT INTO mcp_oauth(
       server_id, authorization_server, authorization_endpoint, token_endpoint, registration_endpoint,
       client_id, client_secret, scope, resource, access_token, refresh_token, token_type, expires_at, updated_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(server_id) DO UPDATE SET
       authorization_server = excluded.authorization_server,
       authorization_endpoint = excluded.authorization_endpoint,
       token_endpoint = excluded.token_endpoint,
       registration_endpoint = excluded.registration_endpoint,
       client_id = excluded.client_id,
       client_secret = excluded.client_secret,
       scope = excluded.scope,
       resource = excluded.resource,
       access_token = excluded.access_token,
       refresh_token = excluded.refresh_token,
       token_type = excluded.token_type,
       expires_at = excluded.expires_at,
       updated_at = excluded.updated_at`,
    [
      record.serverId,
      record.authorizationServer,
      record.authorizationEndpoint,
      record.tokenEndpoint,
      record.registrationEndpoint,
      record.clientId,
      record.clientSecret,
      record.scope,
      record.resource,
      record.accessToken,
      record.refreshToken,
      record.tokenType,
      record.expiresAt,
      record.updatedAt,
    ],
  );
}

export async function deleteOAuth(serverId: string): Promise<void> {
  await db.exec("DELETE FROM mcp_oauth WHERE server_id = ?", [serverId]);
}

// ---- settings ------------------------------------------------------------

export async function readSettings(): Promise<McpSettings> {
  const row = await db.get<{ sub_agent_access: number; updated_at: number }>(
    "SELECT sub_agent_access, updated_at FROM mcp_settings WHERE id = 1",
  );
  return { subAgentAccess: row?.sub_agent_access === 1, updatedAt: row?.updated_at ?? 0 };
}

export async function ensureSettings(): Promise<McpSettings> {
  const current = await readSettings();
  if (!current.updatedAt) {
    const now = Date.now();
    await db.exec(
      `INSERT INTO mcp_settings(id, sub_agent_access, updated_at) VALUES (1,0,?)
       ON CONFLICT(id) DO NOTHING`,
      [now],
    );
    return { subAgentAccess: false, updatedAt: now };
  }
  return current;
}

export async function saveSettings(patch: { subAgentAccess?: boolean }): Promise<McpSettings> {
  const current = await ensureSettings();
  const next: McpSettings = {
    subAgentAccess: patch.subAgentAccess ?? current.subAgentAccess,
    updatedAt: Date.now(),
  };
  await db.exec(
    `INSERT INTO mcp_settings(id, sub_agent_access, updated_at) VALUES (1,?,?)
     ON CONFLICT(id) DO UPDATE SET sub_agent_access = excluded.sub_agent_access, updated_at = excluded.updated_at`,
    [next.subAgentAccess ? 1 : 0, next.updatedAt],
  );
  return next;
}
