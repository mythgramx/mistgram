import type { McpServerView, McpToolRecord } from "./types.ts";

export function oneLine(value: string, max = 160): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function toolNames(tools: McpToolRecord[], enabled: boolean, max = 12): string {
  const names = tools.filter((tool) => tool.enabled === enabled).map((tool) => tool.name);
  if (!names.length) return "";
  const shown = names.slice(0, max).join(", ");
  return names.length > max ? `${shown}, +${names.length - max} more` : shown;
}

/** One-line summary used by the MCP tools so the model can pick a server by name. */
export function describeServer(server: McpServerView): string {
  const kind = server.kind === "remote" ? `remote · ${server.authType === "oauth" ? "OAuth" : "no auth"}` : "local";
  const state =
    server.status === "connected"
      ? "connected"
      : server.status === "needs_auth"
        ? "needs authorization"
        : server.status === "error"
          ? `error: ${oneLine(server.statusMessage ?? "connection failed", 140)}`
          : server.status;
  const counts = `${server.tools.length} tools (${server.enabledToolCount} enabled)`;
  const enabled = toolNames(server.tools, true);
  const disabled = toolNames(server.tools, false);
  const parts = [`- ${server.name} — ${kind} · ${state} · ${counts}`];
  if (enabled) parts.push(`  tools: ${enabled}`);
  if (disabled) parts.push(`  disabled: ${disabled}`);
  if (server.description) parts.push(`  ${oneLine(server.description, 200)}`);
  return parts.join("\n");
}
