import type { TeamToolRuntime } from "./types.ts";

/**
 * Appended to a team agent's own system prompt. The persona stays the user's; this block only
 * documents the coordination contract so the model knows the three team tools exist.
 */
export function teamSection(runtime: TeamToolRuntime): string {
  const tools = [
    "- `list_agent_team_members` returns everyone you can delegate to, with the exact agent ID and role.",
    "- `delegate_task_or_send_message` sends a task, question or update to one or more of them by agent ID.",
    "- `get_team_members_status` reports whether they are working, idle, failed or unavailable.",
  ];

  if (runtime.role === "ceo") {
    return [
      "## Multi-agent organisation",
      `You are “${runtime.agentName}”, the CEO agent of ${runtime.teamName}.`,
      ...tools,
      "- The agents you delegate to are team leaders. Each leader splits your task among its own members and reports back to you.",
      "- You do not do the team's work yourself: decide which team owns which part, delegate it, and combine the reports into one answer for the user.",
      "- Give each leader a clear, self-contained task with the context, constraints and expected result. Independent tasks can go to several leaders in parallel.",
      "- When the reports are in, answer the user once with the combined result. Only ask a leader for a follow-up when its report is missing something you need.",
    ].join("\n");
  }

  if (runtime.role === "leader") {
    return [
      "## Multi-agent team",
      `You are “${runtime.agentName}”, the leader of the “${runtime.teamName}” team.`,
      ...tools,
      "- You own the request you were given: split it into independent tasks, delegate them, and combine the reports into the answer you send back.",
      "- Delegate one clear, self-contained task per message. Independent tasks can go out in parallel.",
      "- Teammates report back with `delegate_task_or_send_message`; answer once you have what you need.",
      "- If another agent (the CEO or a leader) gave you this task, send your combined result back to that agent, not to the user.",
    ].join("\n");
  }

  return [
    "## Multi-agent team",
    `You are “${runtime.agentName}”, a member of the “${runtime.teamName}” team.`,
    ...tools,
    "- You are a member: complete the delegated work with your tools, then report the result to the leader with `delegate_task_or_send_message`.",
    "- Your final text is your report to the leader. Do not ask the user for input.",
  ].join("\n");
}
