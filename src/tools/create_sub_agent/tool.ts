import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { createSubAgent } from "../../subagents/store.ts";

export const schema = z.object({
  name: z
    .string()
    .min(1)
    .max(70)
    .regex(
      /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/,
      "Sub-agent name must use lowercase letters, digits and single hyphens or underscores.",
    )
    .describe("Unique lowercase call name, using letters, digits, and single hyphens or underscores; maximum 70 characters."),
  description: z
    .string()
    .min(1)
    .max(300)
    .describe("Concise description of the sub-agent's responsibility and intended use."),
  system_prompt: z
    .string()
    .min(1)
    .describe("System instructions defining the sub-agent's role, objectives, workflow, output requirements, and constraints."),
});

export const createSubAgentTool = defineTool({
  name: "create_sub_agent",
  description:
    "Create and register a specialized sub-agent for a specific task or responsibility. Its name must be unique, lowercase, and contain only lowercase letters, digits, hyphens, or underscores; it becomes callable by call_sub_agents.",
  schema,
  async execute(args) {
    try {
      const { defaultSubAgentTools } = await import("../../subagents/tools.ts");
      const agent = await createSubAgent({
        name: args.name,
        description: args.description,
        systemPrompt: args.system_prompt,
        tools: defaultSubAgentTools(),
      });
      return ok(
        `Created sub-agent “${agent.name}”.\n` +
          `- Description: ${agent.description}\n` +
          `- System prompt: ${agent.systemPromptPath}\n` +
          `- Tools: ${agent.tools.length} enabled\n` +
          `Call it with call_sub_agents. Adjust its tools on the Sub-agents page.`,
      );
    } catch (err) {
      return fail(`Could not create sub-agent: ${(err as Error).message}`);
    }
  },
});
