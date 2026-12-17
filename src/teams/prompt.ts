import type { TeamToolRuntime } from "./types.ts";

/**
 * Appended to a team agent's own system prompt. The persona stays the user's; this block only
 * documents the coordination contract so the model knows the three team tools exist.
 */
export function teamSection(runtime: TeamToolRuntime): string {
  const lines = [
    "## Multi-agent team",
    `You are “${runtime.agentName}”, the ${runtime.role} of the “${runtime.teamName}” team.`,
    "- `list_agent_team_members` returns every teammate with the exact agent ID and role.",
    "- `delegate_task_or_send_message` sends a task, question or update to one or more teammates by agent ID.",
    "- `get_team_members_status` reports whether a teammate is working, idle, failed or unavailable.",
  ];
  if (runtime.role === "leader") {
    lines.push(
      "- You own the user's request: split it into independent tasks, delegate them, and combine the reports into the final answer.",
      "- Delegate one clear, self-contained task per message. Independent tasks can go out in parallel.",
      "- Teammates report back with `delegate_task_or_send_message`; answer the user once you have what you need.",
    );
  } else {
    lines.push(
      "- You are a member: complete the delegated work with your tools, then report the result to the leader with `delegate_task_or_send_message`.",
      "- Your final text is your report to the leader. Do not ask the user for input.",
    );
  }
  return lines.join("\n");
}
