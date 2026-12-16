import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import type { AgentEvent } from "../../session/events.ts";
import { describeServer } from "../../mcp/format.ts";
import { connectServer, getMcpServerView } from "../../mcp/manager.ts";
import { oauthCallbackUrl } from "../../mcp/public-url.ts";
import { createServer } from "../../mcp/store.ts";
import { sleep } from "../../util/async.ts";

const CONNECT_TIMEOUT_MS = 3 * 60 * 1000;
const POLL_INTERVAL_MS = 2000;

export const schema = z.object({
  mcp_server_name: z.string().min(1).describe("A name for the MCP server."),
  mcp_server_description: z
    .string()
    .min(1)
    .describe("A short description of what the MCP server provides or is used for."),
  url: z.string().min(1).describe("The remote MCP server URL; must use http:// or https://."),
  auth_type: z
    .enum(["no_auth", "oauth"])
    .describe("Authentication method for the MCP server."),
});

interface WaitResult {
  connected: boolean;
  status: string;
  message: string | null;
  aborted?: boolean;
}

/** Poll until the user finishes the browser authorization, the server errors, or 3 minutes pass. */
async function waitForServer(serverId: string, signal: AbortSignal): Promise<WaitResult> {
  const deadline = Date.now() + CONNECT_TIMEOUT_MS;
  let last: WaitResult = { connected: false, status: "pending", message: null };
  while (Date.now() < deadline) {
    if (signal.aborted) return { ...last, aborted: true };
    const view = await getMcpServerView(serverId).catch(() => undefined);
    if (view) {
      last = { connected: view.status === "connected", status: view.status, message: view.statusMessage };
      if (view.status === "connected") return last;
      if (view.status === "error") return last;
    }
    await sleep(Math.min(POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())));
  }
  return { ...last, status: "timeout" };
}

export const connectRemoteMcpTool = defineTool({
  name: "connect_remote_mcp",
  description:
    "Connect to a remote MCP server. Provide the server name, description, MCP server URL, and authentication method. Use no_auth for unauthenticated servers or oauth for servers requiring OAuth authorization.",
  schema,
  async execute(args, ctx) {
    let serverId: string;
    let serverName = args.mcp_server_name;
    let logo: string | null = null;
    try {
      const server = await createServer({
        kind: "remote",
        name: args.mcp_server_name,
        description: args.mcp_server_description,
        url: args.url,
        authType: args.auth_type,
      });
      serverId = server.id;
      serverName = server.name;
      logo = server.logoUrl;
    } catch (err) {
      return fail(`status=error\nCould not save the MCP server: ${(err as Error).message}`);
    }

    const emit = (event: Omit<Extract<AgentEvent, { type: "mcp_connect" }>, "type" | "toolCallId">) => {
      ctx.emit?.({
        type: "mcp_connect",
        toolCallId: ctx.toolCallId ?? "",
        ...event,
      });
    };
    const target = { id: serverId, name: serverName, kind: "remote" as const, logo, url: args.url };

    const result = await connectServer(serverId, { redirectUri: oauthCallbackUrl() });

    if (result.connected) {
      const view = await getMcpServerView(serverId);
      emit({ server: target, status: "connected" });
      return ok(
        [
          "status=connected",
          view ? describeServer(view) : `${serverName} is connected.`,
          "",
          "Its tools are now available to the agent.",
        ].join("\n"),
      );
    }

    if (result.needsAuth && result.authUrl) {
      emit({ server: target, url: result.authUrl, status: "pending" });
      const waited = await waitForServer(serverId, ctx.signal);
      if (waited.connected) {
        const view = await getMcpServerView(serverId);
        emit({ server: target, url: result.authUrl, status: "connected" });
        return ok(
          [
            "status=connected",
            view ? describeServer(view) : `${serverName} is connected.`,
            "",
            "Its tools are now available to the agent.",
          ].join("\n"),
        );
      }
      if (waited.aborted) {
        emit({
          server: target,
          url: result.authUrl,
          status: "failed",
          message: "Connection cancelled.",
        });
        return fail("The MCP authorization request was cancelled.");
      }
      if (waited.status === "error") {
        emit({ server: target, url: result.authUrl, status: "failed", message: waited.message ?? undefined });
        return fail(`status=error\n${serverName} failed to connect: ${waited.message ?? "unknown error"}`);
      }
      emit({
        server: target,
        url: result.authUrl,
        status: "timeout",
        message: "Authorization was not completed in time.",
      });
      return ok(
        `status=timeout\nThe user did not finish authorizing ${serverName} within 3 minutes. The authorization link is still in the chat. Ask the user to complete it, then call connect_remote_mcp again or check list_available_mcp_servers.`,
      );
    }

    emit({ server: target, status: "failed", message: result.error ?? undefined });
    return fail(
      [
        "status=error",
        `${serverName} did not connect: ${result.error ?? "unknown error"}`,
        args.auth_type === "no_auth"
          ? "If this server requires sign-in, call connect_remote_mcp again with auth_type=oauth."
          : "Check the URL and try again, or ask the user to review the server on the MCP page.",
      ].join("\n"),
    );
  },
});
