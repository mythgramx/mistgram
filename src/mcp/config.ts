import type { LocalMcpConfig } from "./types.ts";

const MAX_CONFIG_BYTES = 512 * 1024;

function asStringMap(value: unknown, field: string): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${field} must be an object of environment variables.`);
  }
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!key.trim()) continue;
    if (typeof raw === "string") out[key] = raw;
    else if (typeof raw === "number" || typeof raw === "boolean") out[key] = String(raw);
    else throw new Error(`${field}.${key} must be a string.`);
  }
  return out;
}

function asArgs(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("args must be an array of strings.");
  return value.map((item, index) => {
    if (typeof item === "string") return item;
    if (typeof item === "number" || typeof item === "boolean") return String(item);
    throw new Error(`args[${index}] must be a string.`);
  });
}

function entryFromObject(value: Record<string, unknown>): LocalMcpConfig {
  const command = typeof value.command === "string" ? value.command.trim() : "";
  if (!command) {
    throw new Error(
      'The MCP configuration needs a "command" (for example "npx"), or a "mcpServers" object with one entry.',
    );
  }
  const cwd = typeof value.cwd === "string" && value.cwd.trim() ? value.cwd.trim() : null;
  return {
    command,
    args: asArgs(value.args),
    env: asStringMap(value.env, "env"),
    cwd,
    raw: JSON.stringify(value, null, 2),
  };
}

/**
 * Parse a local MCP server configuration. Accepts the shape used by MCP clients
 * (`{ "mcpServers": { "name": { command, args, env } } }`) or a bare
 * `{ command, args, env }` object, passed as an object or as JSON text.
 */
export function parseLocalConfig(input: unknown): LocalMcpConfig {
  let value = input;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) throw new Error("Paste the MCP server configuration JSON.");
    if (text.length > MAX_CONFIG_BYTES) throw new Error("The MCP configuration is too large.");
    try {
      value = JSON.parse(text);
    } catch (err) {
      throw new Error(`The MCP configuration is not valid JSON: ${(err as Error).message}`, { cause: err });
    }
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The MCP configuration must be a JSON object.");
  }
  const record = value as Record<string, unknown>;

  const servers = record.mcpServers;
  if (servers !== undefined && servers !== null) {
    if (typeof servers !== "object" || Array.isArray(servers)) {
      throw new Error('"mcpServers" must be an object with one server entry.');
    }
    const entries = Object.entries(servers as Record<string, unknown>);
    if (!entries.length) throw new Error('"mcpServers" is empty. Add one server entry.');
    if (entries.length > 1) {
      throw new Error(
        `"mcpServers" contains ${entries.length} servers (${entries.map(([key]) => key).join(", ")}). Add one server at a time so each gets its own card.`,
      );
    }
    const [key, entry] = entries[0];
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`mcpServers.${key} must be an object.`);
    }
    const parsed = entryFromObject(entry as Record<string, unknown>);
    parsed.raw = JSON.stringify(value, null, 2);
    return parsed;
  }

  return entryFromObject(record);
}

export function configToCommandLine(config: { command: string | null; args: string[] }): string {
  if (!config.command) return "";
  return [config.command, ...config.args].join(" ");
}
