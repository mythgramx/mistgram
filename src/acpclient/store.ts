import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { datadir } from "../datadir/index.ts";
import { db } from "../db/index.ts";
import { newId } from "../util/ids.ts";
import { createLogger } from "../util/logger.ts";
import type { AcpAgentRecord, AcpAgentStatus, AcpConnectInput } from "./types.ts";

const log = createLogger("acpclient");
const MAX_NAME = 80;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

interface AcpAgentRow {
  id: string;
  name: string;
  command: string;
  args: string;
  env: string;
  cwd: string | null;
  website: string | null;
  logo_url: string | null;
  description: string | null;
  preset_id: string | null;
  status: string;
  status_message: string | null;
  agent_version: string | null;
  protocol_version: number | null;
  created_at: number;
  updated_at: number;
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}

function toRecord(row: AcpAgentRow): AcpAgentRecord {
  return {
    id: row.id,
    name: row.name,
    command: row.command,
    args: parseJson<string[]>(row.args, []),
    env: parseJson<Record<string, string>>(row.env, {}),
    cwd: row.cwd,
    website: row.website,
    logoUrl: row.logo_url,
    description: row.description,
    presetId: row.preset_id,
    status: (row.status as AcpAgentStatus) ?? "disconnected",
    statusMessage: row.status_message,
    agentVersion: row.agent_version,
    protocolVersion: row.protocol_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function validateName(raw: string): string {
  const name = String(raw ?? "").trim();
  if (!name) throw new Error("An agent name is required.");
  if (name.length > MAX_NAME) throw new Error(`The agent name must be ${MAX_NAME} characters or fewer.`);
  return name;
}

function validateCommand(raw: string): string {
  const command = String(raw ?? "").trim();
  if (!command) {
    throw new Error("A launch command is required, for example `npx` or `opencode`.");
  }
  return command;
}

function validateArgs(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error("args must be an array of strings.");
  return raw.map((value) => {
    if (typeof value !== "string") throw new Error("Every entry of args must be a string.");
    return value;
  });
}

function validateEnv(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("env must be an object of NAME=value pairs.");
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!ENV_KEY.test(key)) throw new Error(`“${key}” is not a valid environment variable name.`);
    if (value === null || value === undefined) continue;
    env[key] = String(value);
  }
  return env;
}

function validateCwd(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const cwd = String(raw).trim();
  if (!isAbsolute(cwd)) throw new Error("The working directory must be an absolute path.");
  return cwd;
}

function validateUrl(raw: string | null | undefined, label: string): string | null {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const value = String(raw).trim();
  if (!/^https?:\/\//i.test(value)) throw new Error(`${label} must start with http:// or https://.`);
  return value;
}

export async function listAcpAgents(): Promise<AcpAgentRecord[]> {
  const rows = await db.all<AcpAgentRow>("SELECT * FROM acp_agents ORDER BY name COLLATE NOCASE ASC");
  return rows.map(toRecord);
}

export async function getAcpAgent(id: string): Promise<AcpAgentRecord | null> {
  const row = await db.get<AcpAgentRow>("SELECT * FROM acp_agents WHERE id = ?", [id]);
  return row ? toRecord(row) : null;
}

export async function getAcpAgentByName(name: string): Promise<AcpAgentRecord | null> {
  const row = await db.get<AcpAgentRow>("SELECT * FROM acp_agents WHERE name = ?", [name.trim()]);
  return row ? toRecord(row) : null;
}

/** Create the agent, or replace the launch settings of the agent that already has this name. */
export async function saveAcpAgent(input: AcpConnectInput): Promise<AcpAgentRecord> {
  const name = validateName(input.name);
  const command = validateCommand(input.command);
  const args = validateArgs(input.args);
  const env = validateEnv(input.env);
  const cwd = validateCwd(input.cwd);
  const website = validateUrl(input.website, "The website");
  const logoUrl = validateUrl(input.logoUrl, "The logo URL");
  const description = input.description ? String(input.description).trim().slice(0, 400) : null;
  const existing = await getAcpAgentByName(name);
  const now = Date.now();
  if (existing) {
    await db.exec(
      `UPDATE acp_agents SET command = ?, args = ?, env = ?, cwd = ?, website = ?, logo_url = ?,
         description = ?, preset_id = ?, status = 'disconnected', status_message = NULL, updated_at = ?
       WHERE id = ?`,
      [
        command,
        JSON.stringify(args),
        JSON.stringify(env),
        cwd,
        website,
        logoUrl,
        description,
        input.presetId ?? existing.presetId,
        now,
        existing.id,
      ],
    );
    log.info(`updated ACP agent ${existing.id} (${name})`);
    return (await getAcpAgent(existing.id))!;
  }
  const id = newId("acp");
  await db.exec(
    `INSERT INTO acp_agents(id,name,command,args,env,cwd,website,logo_url,description,preset_id,status,status_message,agent_version,protocol_version,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id,
      name,
      command,
      JSON.stringify(args),
      JSON.stringify(env),
      cwd,
      website,
      logoUrl,
      description,
      input.presetId ?? null,
      "disconnected",
      null,
      null,
      null,
      now,
      now,
    ],
  );
  log.info(`created ACP agent ${id} (${name})`);
  return (await getAcpAgent(id))!;
}

/** Update a stored agent by id. The launch settings are replaced; the id and its sessions survive. */
export async function updateAcpAgent(
  id: string,
  input: Partial<AcpConnectInput>,
): Promise<AcpAgentRecord> {
  const current = await getAcpAgent(id);
  if (!current) throw new Error(`ACP agent “${id}” was not found.`);
  const name = input.name === undefined ? current.name : validateName(input.name);
  if (name !== current.name) {
    const clash = await getAcpAgentByName(name);
    if (clash && clash.id !== id) throw new Error(`An ACP agent named “${name}” already exists.`);
  }
  const command = input.command === undefined ? current.command : validateCommand(input.command);
  const args = input.args === undefined ? current.args : validateArgs(input.args);
  const env = input.env === undefined ? current.env : validateEnv(input.env);
  const cwd = input.cwd === undefined ? current.cwd : validateCwd(input.cwd);
  const website = input.website === undefined ? current.website : validateUrl(input.website, "The website");
  const logoUrl = input.logoUrl === undefined ? current.logoUrl : validateUrl(input.logoUrl, "The logo URL");
  const description =
    input.description === undefined
      ? current.description
      : input.description
        ? String(input.description).trim().slice(0, 400)
        : null;
  await db.exec(
    `UPDATE acp_agents SET name = ?, command = ?, args = ?, env = ?, cwd = ?, website = ?, logo_url = ?,
       description = ?, status = 'disconnected', status_message = NULL, updated_at = ? WHERE id = ?`,
    [
      name,
      command,
      JSON.stringify(args),
      JSON.stringify(env),
      cwd,
      website,
      logoUrl,
      description,
      Date.now(),
      id,
    ],
  );
  return (await getAcpAgent(id))!;
}

export async function setAcpAgentStatus(
  id: string,
  status: AcpAgentStatus,
  info: { message?: string | null; version?: string | null; protocol?: number | null } = {},
): Promise<void> {
  await db.exec(
    `UPDATE acp_agents SET status = ?, status_message = ?, agent_version = COALESCE(?, agent_version),
       protocol_version = COALESCE(?, protocol_version), updated_at = ? WHERE id = ?`,
    [status, info.message ?? null, info.version ?? null, info.protocol ?? null, Date.now(), id],
  );
}

export async function deleteAcpAgent(id: string): Promise<void> {
  await db.exec("DELETE FROM acp_agents WHERE id = ?", [id]);
  await db.exec("DELETE FROM acp_agent_sessions WHERE agent_id = ?", [id]);
  await db.exec("DELETE FROM acp_events WHERE run_id IN (SELECT id FROM acp_runs WHERE agent_id = ?)", [id]);
  await db.exec("DELETE FROM acp_runs WHERE agent_id = ?", [id]);
}

export interface StoredAcpSession {
  acpSessionId: string;
  cwd: string;
}

export async function getAcpSession(sessionId: string, agentId: string): Promise<StoredAcpSession | null> {
  const row = await db.get<{ acp_session_id: string; cwd: string }>(
    "SELECT acp_session_id, cwd FROM acp_agent_sessions WHERE session_id = ? AND agent_id = ?",
    [sessionId, agentId],
  );
  return row ? { acpSessionId: row.acp_session_id, cwd: row.cwd } : null;
}

export async function setAcpSession(
  sessionId: string,
  agentId: string,
  acpSessionId: string,
  cwd: string,
): Promise<void> {
  const now = Date.now();
  await db.exec(
    `INSERT INTO acp_agent_sessions(session_id, agent_id, acp_session_id, cwd, created_at, updated_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(session_id, agent_id) DO UPDATE SET acp_session_id = excluded.acp_session_id,
       cwd = excluded.cwd, updated_at = excluded.updated_at`,
    [sessionId, agentId, acpSessionId, cwd, now, now],
  );
}

export async function clearAcpSession(sessionId: string, agentId: string): Promise<number> {
  const before = await db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM acp_agent_sessions WHERE session_id = ? AND agent_id = ?",
    [sessionId, agentId],
  );
  await db.exec("DELETE FROM acp_agent_sessions WHERE session_id = ? AND agent_id = ?", [sessionId, agentId]);
  return before?.n ?? 0;
}

export async function clearAgentAcpSessions(agentId: string): Promise<void> {
  await db.exec("DELETE FROM acp_agent_sessions WHERE agent_id = ?", [agentId]);
}

function safeFolder(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "agent"
  );
}

export function acpOutputPath(agentName: string, runId: string): string {
  return join(datadir.acpOutput, safeFolder(agentName), `${runId}.md`);
}

export async function writeAcpOutput(input: {
  agent: string;
  runId: string;
  prompt: string;
  output: string;
  error?: string | null;
}): Promise<string> {
  const file = acpOutputPath(input.agent, input.runId);
  await mkdir(dirname(file), { recursive: true });
  const body = [
    `# ACP agent: ${input.agent}`,
    "",
    `- Run: ${input.runId}`,
    `- Finished: ${new Date().toISOString()}`,
    `- Status: ${input.error ? "error" : "done"}`,
    "",
    "## Prompt",
    "",
    input.prompt,
    "",
    "## Output",
    "",
    input.error ? `Error: ${input.error}` : input.output,
    "",
  ].join("\n");
  await writeFile(file, body, "utf8");
  return file;
}
