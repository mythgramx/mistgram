import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { describeServer } from "../../mcp/format.ts";
import { listMcpServerViews } from "../../mcp/manager.ts";

export const schema = z.object({});

export const listAvailableMcpServersTool = defineTool({
  name: "list_available_mcp_servers",
  description:
    "List all MCP servers currently available to the agent, including their names, descriptions, and connection status.",
  schema,
  readOnly: true,
  async execute() {
    try {
      const servers = await listMcpServerViews();
      if (!servers.length) {
        return ok(
          "No MCP servers are configured yet. Add one with connect_remote_mcp (remote URL) or connect_local_mcp_server (stdio command), or ask the user to add it on the MCP page.",
        );
      }
      const connected = servers.filter((server) => server.status === "connected");
      const tools = servers.reduce((total, server) => total + server.tools.length, 0);
      const enabled = servers.reduce((total, server) => total + server.enabledToolCount, 0);
      return ok(
        [
          `MCP servers (${servers.length} configured, ${connected.length} connected, ${tools} tools, ${enabled} enabled):`,
          "",
          ...servers.map(describeServer),
          "",
          "Call a server's tools directly by name. Use connect_remote_mcp or connect_local_mcp_server to add another server.",
        ].join("\n"),
      );
    } catch (err) {
      return fail(`Could not list MCP servers: ${(err as Error).message}`);
    }
  },
});
