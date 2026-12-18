import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";

export const schema = z.object({});

export const listAvailableAcpAgentsTool = defineTool({
  name: "list_available_acp_agents",
  description:
    "Retrieve a list of all connected ACP-compatible agents, including their unique IDs, names, and availability information.",
  schema,
  readOnly: true,
  async execute(_args, ctx) {
    const { acpAgentManager } = await import("../../acpclient/manager.ts");
    try {
      const agents = await acpAgentManager.list();
      if (!agents.length) {
        return ok(
          [
            "No ACP agents are configured yet.",
            "Add one on Settings → ACP Agents, or call connect_acp_agents with a name, the executable and its arguments.",
          ].join("\n"),
        );
      }
      const body = agents
        .map((agent) => {
          const lines = [
            `id=${agent.id}`,
            `name=${agent.name}`,
            `status=${agent.connected ? "connected" : agent.status}`,
            `available=${agent.connected ? "yes" : "no"}`,
            `runs=${agent.runningRuns}`,
            `command=${[agent.command, ...agent.args].join(" ")}`,
          ];
          if (agent.agentVersion) lines.push(`version=${agent.agentVersion}`);
          if (agent.statusMessage) lines.push(`message=${agent.statusMessage.split("\n")[0]}`);
          return lines.join("\n");
        })
        .join("\n\n");
      return ok(`ACP agents (${agents.length}):\n\n${body}`);
    } catch (err) {
      return fail(`Could not list ACP agents: ${(err as Error).message}`);
    }
  },
});
