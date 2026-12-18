import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";

export const schema = z.object({
  acp_agent_id: z
    .string()
    .min(1)
    .describe("The unique ID of the ACP agent whose currently running task should be interrupted."),
  prompt: z.string().min(1).describe("The interruption instruction or message to send to the ACP agent."),
});

export const interruptAcpAgentTool = defineTool({
  name: "Interrupt_acp_agent",
  description:
    "Interrupt a currently running ACP agent task and provide an interruption prompt or instruction explaining what should happen next.",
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
      const result = await acpAgentManager.interrupt({
        sessionId: ctx.sessionId,
        agentId: agent.id,
        prompt: args.prompt,
        workspace: ctx.workspace,
      });
      return ok(
        [
          `agent=${result.agent} acp_agent_id=${result.agentId} run_id=${result.runId} status=${result.status}`,
          "",
          result.output || "(no output)",
        ].join("\n"),
      );
    } catch (err) {
      return fail(`Could not interrupt ${agent.name}: ${(err as Error).message}`);
    }
  },
});
