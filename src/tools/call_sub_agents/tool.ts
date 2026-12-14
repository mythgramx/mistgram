import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";

export const schema = z.object({
  agents: z
    .array(
      z.object({
        agent: z.string().min(1).describe("Name of the sub-agent. Use list_sub_agents to discover available agents."),
        task: z.string().min(1).describe("Clear and detailed instructions for this sub-agent."),
        send_my_context: z
          .boolean()
          .default(false)
          .describe("Whether to share the current conversation with this sub-agent."),
      }),
    )
    .min(1)
    .describe("List of sub-agents to execute. Each agent performs its assigned task."),
  wait_for_output: z
    .boolean()
    .default(true)
    .describe(
      "Whether to wait for all sub-agents to finish and return their results. If false, execute in the background and return the output file paths.",
    ),
});

export const callSubAgentsTool = defineTool({
  name: "call_sub_agents",
  description:
    "Call one or multiple specialized sub-agents to perform tasks. Multiple sub-agents can be executed in parallel. Each sub-agent can receive its own task and optionally a summary of the current conversation. Set wait_for_output to choose whether to wait for results.",
  schema,
  async execute(args, ctx) {
    if (!ctx.subAgents) {
      return fail("Sub-agents are not available in this context.");
    }
    try {
      const results = await ctx.subAgents.call({
        agents: args.agents.map((entry) => ({
          agent: entry.agent,
          task: entry.task,
          send_my_context: entry.send_my_context ?? false,
        })),
        wait_for_output: args.wait_for_output ?? true,
        toolCallId: ctx.toolCallId,
      });

      const body = results
        .map((result) => {
          const meta = `agent=${result.agent} run_id=${result.runId} status=${result.status}${
            result.outputPath ? ` output=${result.outputPath}` : ""
          }`;
          if (result.status === "started") {
            return `${meta}\nThe sub-agent is running in the background. Read its output file when it finishes.`;
          }
          return `${meta}\n${result.output || "(no output)"}`;
        })
        .join("\n\n---\n\n");

      return ok(`Sub-agent results:\n\n${body}`);
    } catch (err) {
      return fail(`Could not call sub-agents: ${(err as Error).message}`);
    }
  },
});
