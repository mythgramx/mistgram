import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";

export const schema = z.object({
  acp_agent_id: z
    .string()
    .min(1)
    .describe(
      "The unique ID of the connected ACP agent to disconnect and delete. Obtain this ID using list_available_acp_agents.",
    ),
});

export const deleteAcpAgentsTool = defineTool({
  name: "delete_acp_agents",
  description:
    "Disconnect and remove a connected ACP-compatible agent from the system using its unique agent ID.",
  schema,
  async execute(args) {
    const { acpAgentManager } = await import("../../acpclient/manager.ts");
    const agent = await acpAgentManager.get(args.acp_agent_id.trim());
    if (!agent) {
      return fail(
        `ACP agent “${args.acp_agent_id}” was not found. Use list_available_acp_agents to get the exact id.`,
      );
    }
    try {
      await acpAgentManager.remove(agent.id);
      return ok(
        [
          "status=deleted",
          `acp_agent_id=${agent.id}`,
          `name=${agent.name}`,
          "The process was stopped and its stored sessions and runs were deleted.",
        ].join("\n"),
      );
    } catch (err) {
      return fail(`Could not delete ${agent.name}: ${(err as Error).message}`);
    }
  },
});
