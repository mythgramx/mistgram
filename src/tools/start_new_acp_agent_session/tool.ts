import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";

export const schema = z.object({
  acp_agent_id: z
    .string()
    .min(1)
    .describe("The unique ID of the connected ACP agent for which a new session should be started."),
});

export const startNewAcpAgentSessionTool = defineTool({
  name: "start_new_acp_agent_session",
  description:
    "Start a new conversation session for an existing connected ACP-compatible agent. This creates a fresh session without requiring the agent to be connected again.",
  schema,
  async execute(args, ctx) {
    const { acpAgentManager } = await import("../../acpclient/manager.ts");
    const agent = await acpAgentManager.get(args.acp_agent_id.trim());
    if (!agent) {
      return fail(
        `ACP agent “${args.acp_agent_id}” was not found. Use list_available_acp_agents to get the exact id.`,
      );
    }
    try {
      const had = await acpAgentManager.resetSession(ctx.sessionId, agent.id);
      return ok(
        [
          `status=reset`,
          `acp_agent_id=${agent.id}`,
          `name=${agent.name}`,
          had
            ? "The previous conversation with this agent in this chat was discarded. The next call starts a fresh ACP session."
            : "This agent had no stored session in this chat. The next call starts a fresh ACP session.",
        ].join("\n"),
      );
    } catch (err) {
      return fail(`Could not start a new session for ${agent.name}: ${(err as Error).message}`);
    }
  },
});
