import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";

export const schema = z.object({
  messages: z
    .array(
      z.object({
        agent_id: z
          .string()
          .min(1)
          .describe("The exact ID of the team member agent that should receive this message."),
        message: z
          .string()
          .min(1)
          .describe(
            "The message to send to the team member. For task assignments, include all necessary context, requirements, constraints, and expected results so the team member can work independently. Can also be a question, instruction, update, feedback, or clarification.",
          ),
      }),
    )
    .min(1)
    .describe(
      "A list of messages to send to team members. Each message can contain a task, instruction, question, update, feedback, clarification request, or general communication.",
    ),
});

export const delegateTaskOrSendMessageTool = defineTool({
  name: "delegate_task_or_send_message",
  description:
    "Delegate tasks or communicate with one or more team members in your multi-agent team. Use this tool whenever you need to send a task, instruction, question, update, feedback, additional context, clarification, or general message to a team member. You can communicate with multiple team members in a single call. For task delegation, provide a clear, complete, and self-contained message containing the objective, relevant context, requirements, constraints, and expected result. Select the most appropriate team member based on their specialization and capabilities. Independent tasks can be assigned to multiple team members simultaneously for parallel execution. Do not assign dependent tasks simultaneously unless the required dependencies or results are already available. This tool can also be used for normal agent-to-agent communication, such as asking questions, requesting clarification, sharing information, providing feedback, sending updates, or continuing a conversation. Always use the exact agent ID of the intended team member. Each team member receives the provided message and can respond with the requested information or the result of the assigned task.",
  schema,
  async execute(args, ctx) {
    const team = ctx.team;
    if (!team) return fail("This tool is only available to an agent that belongs to a multi-agent team.");

    const messages = args.messages
      .map((entry) => ({ agent_id: entry.agent_id.trim(), message: entry.message.trim() }))
      .filter((entry) => entry.agent_id && entry.message);
    if (!messages.length) return fail("Provide at least one message with a team member ID and a message body.");

    const roster = await team.roster();
    const known = new Map(roster.map((agent) => [agent.agentId, agent]));
    const unknown = messages.filter((entry) => !known.has(entry.agent_id));
    if (unknown.length) {
      return fail(
        `Unknown agent ID${unknown.length > 1 ? "s" : ""}: ${unknown
          .map((entry) => entry.agent_id)
          .join(", ")}. Use list_agent_team_members to read the exact IDs.`,
      );
    }
    if (messages.some((entry) => entry.agent_id === team.agentId)) {
      return fail("An agent cannot delegate a task to itself. Pick another team member.");
    }

    const results = await team.deliver(messages);
    const lines = results.map((result) =>
      result.delivered === "started"
        ? `- ${result.name} (${result.agentId}): message delivered, the agent started working on it.`
        : `- ${result.name} (${result.agentId}): message delivered, it will be appended to that agent's running task with its next tool results.`,
    );
    return ok(
      [
        `Delivered ${results.length} message${results.length === 1 ? "" : "s"}:`,
        ...lines,
        "Each recipient replies in this conversation when it is done, which wakes you automatically. End your turn now — do not poll their status, sleep, or resend the task.",
      ].join("\n"),
    );
  },
});
