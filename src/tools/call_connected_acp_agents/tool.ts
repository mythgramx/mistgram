import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";

export const schema = z.object({
  agents: z
    .array(
      z.object({
        acp_agent_id: z
          .string()
          .min(1)
          .describe("Unique ID of the connected ACP agent. Obtain it using list_available_acp_agents."),
        prompt: z.string().min(1).describe("Task instructions or prompt to send to the ACP agent."),
      }),
    )
    .min(1)
    .describe("Connected ACP agents to call concurrently. Each item represents one independent agent execution."),
  wait_for_output: z
    .boolean()
    .default(true)
    .describe(
      "Global setting applied to all agents. True waits for all agent outputs; false runs all agents in the background.",
    ),
});

export const callConnectedAcpAgentsTool = defineTool({
  name: "call_connected_acp_agents",
  description:
    "Call one or multiple connected ACP-compatible agents concurrently. A single global wait_for_output setting determines whether to wait for all agent outputs or run them in the background.",
  schema,
  async execute(args, ctx) {
    const { acpAgentManager } = await import("../../acpclient/manager.ts");

    const known = new Map((await acpAgentManager.list()).map((agent) => [agent.id, agent]));
    const unknown = args.agents.map((item) => item.acp_agent_id).filter((id) => !known.has(id));
    if (unknown.length) {
      const available = [...known.values()].map((agent) => `${agent.id} (${agent.name})`).join(", ");
      return fail(
        `Unknown ACP agent id: ${[...new Set(unknown)].join(", ")}. ` +
          (available
            ? `Connected agents: ${available}.`
            : "No ACP agents are configured yet; add one on Settings → ACP Agents or with connect_acp_agents."),
      );
    }

    const waitForOutput = args.wait_for_output ?? true;
    try {
      const results = await acpAgentManager.call({
        items: args.agents.map((item) => ({ agentId: item.acp_agent_id, prompt: item.prompt })),
        waitForOutput,
        sessionId: ctx.sessionId,
        workspace: ctx.workspace,
        toolCallId: ctx.toolCallId,
        emit: ctx.emit,
      });

      const body = results
        .map((result) => {
          const meta = `agent=${result.agent} acp_agent_id=${result.agentId} run_id=${result.runId} status=${result.status}${
            result.outputPath ? ` output=${result.outputPath}` : ""
          }`;
          if (result.status === "started") {
            return `${meta}\nThe ACP agent is running in the background. Read its output file when it finishes.`;
          }
          return `${meta}\n${result.output || "(no output)"}`;
        })
        .join("\n\n---\n\n");

      return ok(`ACP agent results:\n\n${body}`);
    } catch (err) {
      return fail(`Could not call ACP agents: ${(err as Error).message}`);
    }
  },
});
