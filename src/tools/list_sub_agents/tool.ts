import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { listSubAgents } from "../../subagents/store.ts";

export const schema = z.object({});

export const listSubAgentsTool = defineTool({
  name: "list_sub_agents",
  description:
    "Return the names and descriptions of available sub-agents that can be called with call_sub_agents.",
  schema,
  readOnly: true,
  async execute() {
    try {
      const agents = await listSubAgents();
      if (!agents.length) {
        return ok(
          "No sub-agents are available. Create one with create_sub_agent or on the Sub-agents page, then call it with call_sub_agents.",
        );
      }
      const body = agents
        .map(
          (agent, index) =>
            `${index + 1}. ${agent.name}\n   Description: ${agent.description || "(no description)"}\n   Tools: ${agent.tools.length ? agent.tools.join(", ") : "(none)"}\n   System prompt: ${agent.systemPromptPath}`,
        )
        .join("\n\n");
      return ok(`Available sub-agents (${agents.length}):\n\n${body}\n\nCall one or more with call_sub_agents.`);
    } catch (err) {
      return fail(`Could not list sub-agents: ${(err as Error).message}`);
    }
  },
});
