import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { parseLocalConfig } from "../../mcp/config.ts";
import { describeServer } from "../../mcp/format.ts";
import { connectServer, getMcpServerView } from "../../mcp/manager.ts";
import { createServer } from "../../mcp/store.ts";

export const schema = z.object({
  mcp_server_name: z.string().min(1).describe("A name for the MCP server."),
  mcp_server_description: z
    .string()
    .min(1)
    .describe("A short description of what the MCP server provides or is used for."),
  mcpconfig_json: z
    .union([z.record(z.string(), z.unknown()), z.string().min(1)])
    .describe(
      "The complete MCP server configuration JSON used to connect to the local MCP server. Supply an object, not an array or empty value.",
    ),
});

export const connectLocalMcpServerTool = defineTool({
  name: "connect_local_mcp_server",
  description:
    "Connect to a local MCP server using its MCP configuration JSON. Provide the server name, description, and complete MCP configuration JSON.",
  schema,
  async execute(args) {
    let config;
    try {
      config = parseLocalConfig(args.mcpconfig_json);
    } catch (err) {
      return fail(`status=error\nThe MCP configuration is invalid: ${(err as Error).message}`);
    }

    let serverId: string;
    try {
      const server = await createServer({
        kind: "local",
        name: args.mcp_server_name,
        description: args.mcp_server_description,
        command: config.command,
        args: config.args,
        env: config.env,
        cwd: config.cwd,
        configJson: config.raw,
      });
      serverId = server.id;
    } catch (err) {
      return fail(`status=error\nCould not save the MCP server: ${(err as Error).message}`);
    }

    const result = await connectServer(serverId);
    const view = await getMcpServerView(serverId);
    if (!result.connected || !view) {
      return fail(
        [
          "status=error",
          `${args.mcp_server_name} was saved but did not start: ${result.error ?? "unknown error"}`,
          "Fix the command, args or environment in the configuration JSON, then call connect_local_mcp_server again or ask the user to edit it on the MCP page.",
        ].join("\n"),
      );
    }

    return ok(
      [
        "status=connected",
        describeServer(view),
        "",
        "Its tools are now available to the agent. Call them by their exposed names.",
      ].join("\n"),
    );
  },
});
