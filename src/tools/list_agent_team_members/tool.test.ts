import { test } from "node:test";
import assert from "node:assert/strict";
import type { ToolContext } from "../types.ts";
import type { TeamAgentSummary, TeamToolRuntime } from "../../teams/types.ts";
import { listAgentTeamMembersTool } from "./tool.ts";
import { zodToJsonSchema } from "../index.ts";

const ROSTER: TeamAgentSummary[] = [
  {
    agentId: "agent_leader",
    chatAgentId: "tchat_leader",
    name: "Ada",
    role: "leader",
    description: "Plans the work and reviews results.",
    logo: null,
    teamId: "team_1",
    teamName: "Product crew",
    teamLogo: null,
    teamSize: 3,
    status: "idle",
    running: false,
    pendingTask: false,
    contextTokens: 0,
    contextWindow: 128000,
    updatedAt: 0,
  },
  {
    agentId: "agent_writer",
    chatAgentId: "tchat_writer",
    name: "Miles",
    role: "member",
    description: "Writes the documentation.",
    logo: null,
    teamId: "team_1",
    teamName: "Product crew",
    teamLogo: null,
    teamSize: 3,
    status: "running",
    running: true,
    pendingTask: true,
    contextTokens: 120,
    contextWindow: 128000,
    updatedAt: 0,
  },
];

function runtime(): TeamToolRuntime {
  return {
    chatId: "chat_1",
    agentId: "agent_leader",
    agentName: "Ada",
    role: "leader",
    teamName: "Docs crew",
    roster: async () => ROSTER,
    statuses: async (ids) => ROSTER.filter((agent) => ids.includes(agent.agentId)),
    deliver: async () => [],
  };
}

function ctx(team?: TeamToolRuntime): ToolContext {
  return { workspace: "/tmp", sessionId: "s", signal: new AbortController().signal, model: {}, team };
}

test("list_agent_team_members is unavailable outside a team run", async () => {
  const res: any = await listAgentTeamMembersTool.execute({}, ctx());
  assert.equal(res.isError, true);
  assert.match(res.output, /multi-agent team/);
});

test("list_agent_team_members prints ids, roles and descriptions", async () => {
  const res: any = await listAgentTeamMembersTool.execute({}, ctx(runtime()));
  assert.notEqual(res.isError, true);
  assert.match(res.output, /Docs crew/);
  assert.match(res.output, /agent_leader/);
  assert.match(res.output, /Ada \(leader of “Product crew”\) · you/);
  assert.match(res.output, /agent_writer/);
  assert.match(res.output, /Writes the documentation/);
  assert.equal(listAgentTeamMembersTool.readOnly, true);
});

test("list_agent_team_members has an empty object schema", () => {
  const schema = zodToJsonSchema(listAgentTeamMembersTool.schema) as any;
  assert.deepEqual(schema.properties, {});
});
