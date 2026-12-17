import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import type { TeamAgentSummary } from "../../teams/types.ts";

export const schema = z.object({});

const STATUS_LABELS: Record<TeamAgentSummary["status"], string> = {
  running: "working",
  idle: "idle",
  error: "failed",
  aborted: "idle (stopped)",
  interrupted: "unavailable",
};

/** Roster line shared by the list and status tools so both read the same way. */
export function rosterLine(agent: TeamAgentSummary, selfId?: string): string {
  const self = selfId && agent.agentId === selfId ? " · you" : "";
  const team = agent.teamName ? ` of “${agent.teamName}”` : "";
  return `- ${agent.agentId} — ${agent.name} (${agent.role}${team})${self} — ${agent.description}`;
}

export const listAgentTeamMembersTool = defineTool({
  name: "list_agent_team_members",
  description:
    "Get a list of all agent team members available to the current agent, including each member's exact agent ID, role and description. Use the returned agent IDs when delegating tasks or checking status.",
  schema,
  readOnly: true,
  async execute(_args, ctx) {
    const team = ctx.team;
    if (!team) return fail("This tool is only available to an agent that belongs to a multi-agent team.");
    const roster = await team.roster();
    if (!roster.length) return ok(`The team “${team.teamName}” has no agents yet.`);
    const lines = roster.map((agent) => rosterLine(agent, team.agentId));
    return ok(
      [
        `Team: ${team.teamName}`,
        `You are ${team.agentName} (${team.role}), agent ID ${team.agentId}.`,
        team.role === "ceo" ? "Team leaders you can delegate to:" : "Team members:",
        ...lines,
      ].join("\n"),
    );
  },
});

export const teamStatusLabel = (status: TeamAgentSummary["status"]): string => STATUS_LABELS[status] ?? status;
