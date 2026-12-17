import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { rosterLine, teamStatusLabel } from "../list_agent_team_members/tool.ts";

export const schema = z.object({
  agent_ids: z
    .array(z.string().min(1))
    .min(1)
    .describe(
      "A list of exact agent IDs whose current status should be retrieved. Multiple agents can be checked in a single call.",
    ),
});

export const getTeamMembersStatusTool = defineTool({
  name: "get_team_members_status",
  description:
    "Get the current status of one or more agent team members. Use this tool when you need to check whether specific agents are currently working, idle, waiting, completed, failed, or otherwise unavailable. Provide the exact agent IDs of the agents whose status you want to check. You can check multiple agents in a single call. Use the returned status to monitor delegated tasks, determine whether an agent is available for new work, identify completed work, or detect agents that require attention.",
  schema,
  readOnly: true,
  async execute(args, ctx) {
    const team = ctx.team;
    if (!team) return fail("This tool is only available to an agent that belongs to a multi-agent team.");
    const ids = [...new Set(args.agent_ids.map((id) => id.trim()).filter(Boolean))];
    const roster = await team.roster();
    const known = new Set(roster.map((agent) => agent.agentId));
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length) {
      return fail(
        `Unknown agent ID${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}. Use list_agent_team_members to read the exact IDs.\n${roster
          .map((agent) => rosterLine(agent, team.agentId))
          .join("\n")}`,
      );
    }

    const statuses = await team.statuses(ids);
    const lines = statuses.map((agent) => {
      const parts = [
        `- ${agent.name} (${agent.agentId}): ${teamStatusLabel(agent.status)}`,
        agent.pendingTask ? "has an unreported delegated task" : "",
      ].filter(Boolean);
      return parts.join(" — ");
    });
    const missing = ids.filter((id) => !statuses.some((agent) => agent.agentId === id));
    return ok(
      [`Team: ${team.teamName}`, ...lines, ...missing.map((id) => `- ${id}: unavailable`)].join("\n"),
    );
  },
});
