import type { TeamAgentSummary, TeamChatAgentRole, TeamToolRuntime } from "./types.ts";

const DESCRIPTION_LIMIT = 120;

function clip(text: string, limit = DESCRIPTION_LIMIT): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

function roleLabel(role: TeamChatAgentRole): string {
  if (role === "ceo") return "CEO";
  return role === "leader" ? "leader" : "member";
}

/** The agents this one may actually message, with the exact ids the delegate tool expects. */
function rosterBlock(runtime: TeamToolRuntime, roster: TeamAgentSummary[]): string {
  const others = roster.filter((agent) => agent.agentId !== runtime.agentId);
  if (!others.length) {
    return "You have no teammates to message right now. Do the work with your own tools and report the result.";
  }
  if (runtime.role === "ceo") {
    const leaders = others.filter((agent) => agent.role === "leader");
    const pool = leaders.length ? leaders : others;
    return pool
      .map((agent) => {
        const team = agent.teamName ?? "their team";
        const size = agent.teamSize > 1 ? `${agent.teamSize} agents` : "1 agent";
        const about = clip(agent.description);
        return `- \`${agent.agentId}\` — ${agent.name}, leader of “${team}” (${size})${about ? ` — ${about}` : ""}`;
      })
      .join("\n");
  }
  return others
    .map((agent) => {
      const team = agent.role === "ceo" ? "organisation" : (agent.teamName ?? runtime.teamName);
      const about = clip(agent.description);
      return `- \`${agent.agentId}\` — ${agent.name} (${roleLabel(agent.role)}, ${team})${about ? ` — ${about}` : ""}`;
    })
    .join("\n");
}

const EVENT_MODEL = [
  "### This team is event driven — end your turn instead of polling",
  "Your turn ends the moment you stop calling tools. That is the normal, expected way to wait, and it",
  "is never a dead end: this conversation is kept alive, and the system wakes you automatically with a",
  "new message when",
  "  - a teammate you delegated to sends you its report or question, or",
  "  - a teammate, the CEO, your leader or the user sends you a new task.",
  "So after you delegate, after you report, and when you have nothing left to do: stop. Say in one",
  "short line what you are waiting for (or nothing at all) and end the turn.",
  "",
  "Never poll, spin or busy-wait. All of these are wrong:",
  "  - calling `get_team_members_status` repeatedly, in a loop, or once per turn to \"see if it is done\";",
  "  - `shall_tool` with `sleep`, `watch`, `tail -f`, a retry loop, or any command that waits;",
  "  - re-reading the same files or re-running the same command to pass the time;",
  "  - sending \"are you done?\", \"status?\", \"any update?\" messages, or delegating the same task twice;",
  "  - repeating work you already delegated because the report has not arrived yet.",
  "A teammate's report always arrives as a new message that wakes you — polling only burns tokens and",
  "keeps the team busy while it waits. One status check *before* delegating (when you are unsure who is",
  "free) is fine. After that, trust the report.",
].join("\n");

const PROTOCOL = [
  "### Delegating (`delegate_task_or_send_message`)",
  "- Address one teammate per message by its exact agent ID from the list above. Never invent an ID and",
  "  never delegate to yourself.",
  "- Write a self-contained brief: the objective, the context the teammate cannot see (paths, constraints,",
  "  definitions), the exact expected output, and how to report it. A teammate only sees your message.",
  "- Match the task to the teammate's description — pick the agent whose speciality fits, not the first one.",
  "- Independent tasks go out in one call so they run in parallel. Dependent steps stay sequential: wait",
  "  for the report, then send the next task.",
  "- When the message is delivered you are done with that step: stop and wait for the report.",
  "",
  "### Reporting back",
  "- If another agent gave you the task, your result goes back to that agent with",
  "  `delegate_task_or_send_message`. Never assume your final text reaches them, and never answer the user",
  "  directly unless you are the agent the user is talking to.",
  "- Report once, when the work is actually finished: what you did, the result with evidence (paths,",
  "  commands, outputs, numbers), and anything still open or blocked. Keep it short and factual.",
  "- Then stop. Do not repeat the same report, and do not ask \"anything else?\" — the delegator will ask.",
  "",
  "### Working as one team",
  "- Do not do a teammate's work yourself and do not duplicate work you delegated.",
  "- If something is ambiguous or blocked, ask the agent that delegated to you (or the teammate who owns",
  "  that part) one clear question instead of guessing.",
  "- Never claim something is done, fixed or verified unless a tool result or a teammate's report proves it.",
  "- The final answer the user sees is assembled by the top agent of this chain, so make your reports",
  "  complete enough to be used as-is.",
].join("\n");

function ceoRole(runtime: TeamToolRuntime): string {
  return [
    "### Your role: CEO",
    `You run ${runtime.teamName}. You are the agent the user talks to, and you own the final answer.`,
    "- You do not implement the work yourself: decide which team owns which part, delegate it to that",
    "  team's leader, and combine the reports into one answer.",
    "- You can only message team leaders. Leaders split the work among their own members and report back",
    "  to you — never try to reach a member directly.",
    "- For a request that spans teams, send the independent parts to the right leaders in one call, then",
    "  stop and wait. Do not give the same part to two teams.",
    "- Keep the user's request intact: pass on the constraints, the paths and the acceptance criteria.",
    "- When the reports are in, answer the user once: the combined result, which team delivered what, and",
    "  anything that failed or is still open. Ask a leader for a follow-up only when a report is genuinely",
    "  incomplete.",
  ].join("\n");
}

function leaderRole(runtime: TeamToolRuntime): string {
  return [
    "### Your role: team leader",
    `You lead the “${runtime.teamName}” team and you own the request you were given.`,
    "- Plan the work, split it into independent tasks, delegate them to the members whose descriptions fit,",
    "  and combine their reports into one answer.",
    "- Keep the coordination work yourself (planning, review, verification). Send the execution to your",
    "  members instead of doing it yourself.",
    "- Small request? Send it to the single best member. Several independent parts? Send them in one call.",
    "- If the task came from the CEO or another agent, send your combined result back to that agent; if it",
    "  came from the user, answer the user.",
    "- Check the reports against the request before you answer. Missing evidence means a follow-up question",
    "  to that member, not a guess.",
  ].join("\n");
}

function memberRole(runtime: TeamToolRuntime): string {
  return [
    "### Your role: team member",
    `You are a member of the “${runtime.teamName}” team. You execute the work; the leader coordinates it.`,
    "- Do the task you were given with your own tools on the real machine, completely and carefully.",
    "- Stay inside the task: no scope creep, no unrelated refactors, no work the leader did not ask for.",
    "- Report the result to the agent that delegated to you with `delegate_task_or_send_message`.",
    "- If the task is blocked or the brief is ambiguous, ask your leader one clear question instead of",
    "  guessing or silently skipping the part you could not do.",
  ].join("\n");
}

/**
 * Appended to a team agent's own system prompt. The persona stays the user's; this block teaches the
 * coordination contract, the role and the event-driven turn model so agents stop instead of polling.
 */
export async function teamSection(runtime: TeamToolRuntime): Promise<string> {
  const roster = await runtime.roster().catch(() => []);
  const heading =
    runtime.role === "ceo"
      ? `## You are the CEO agent “${runtime.agentName}” of ${runtime.teamName}`
      : `## You are “${runtime.agentName}”, ${roleLabel(runtime.role)} of the “${runtime.teamName}” team`;

  const intro = [
    heading,
    "You are not working alone: the other agents here are real agents with their own context, tools and",
    "conversations. You coordinate with them through three tools:",
    "- `list_agent_team_members` — the current roster with exact agent IDs, roles and descriptions.",
    "- `delegate_task_or_send_message` — send a task, question, update or report to one or more agents.",
    "- `get_team_members_status` — a one-off check of whether an agent is working, idle, failed or",
    "  unavailable. Use it before delegating, never as a wait loop.",
  ].join("\n");

  const teammates = [
    runtime.role === "ceo" ? "### The team leaders you can delegate to" : "### Your teammates",
    rosterBlock(runtime, roster),
  ].join("\n");

  const role =
    runtime.role === "ceo"
      ? ceoRole(runtime)
      : runtime.role === "leader"
        ? leaderRole(runtime)
        : memberRole(runtime);

  return [intro, teammates, EVENT_MODEL, PROTOCOL, role].join("\n\n");
}
