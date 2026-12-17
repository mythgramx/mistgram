import { test } from "node:test";
import assert from "node:assert/strict";
import type { ToolContext } from "../types.ts";
import type { TeamAgentSummary, TeamToolRuntime } from "../../teams/types.ts";
import { getTeamMembersStatusTool } from "./tool.ts";
import { zodToJsonSchema } from "../index.ts";

const ROSTER: TeamAgentSummary[] = [
  {
    agentId: "agent_leader",
    chatAgentId: "tchat_leader",
    name: "Ada",
    role: "leader",
    description: "Plans the work.",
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

test("get_team_members_status is unavailable outside a team run", async () => {
  const res: any = await getTeamMembersStatusTool.execute({ agent_ids: ["agent_leader"] }, ctx());
  assert.equal(res.isError, true);
  assert.match(res.output, /multi-agent team/);
});

test("get_team_members_status reports live state", async () => {
  const res: any = await getTeamMembersStatusTool.execute(
    { agent_ids: ["agent_writer", "agent_leader"] },
    ctx(runtime()),
  );
  assert.notEqual(res.isError, true);
  assert.match(res.output, /Miles \(agent_writer\): working/);
  assert.match(res.output, /unreported delegated task/);
  assert.match(res.output, /Ada \(agent_leader\): idle/);
  assert.equal(getTeamMembersStatusTool.readOnly, true);
});

test("get_team_members_status rejects unknown agent ids with the roster", async () => {
  const res: any = await getTeamMembersStatusTool.execute({ agent_ids: ["agent_ghost"] }, ctx(runtime()));
  assert.equal(res.isError, true);
  assert.match(res.output, /Unknown agent ID/);
  assert.match(res.output, /agent_ghost/);
  assert.match(res.output, /agent_leader/);
});

test("get_team_members_status keeps the documented schema", () => {
  const schema = zodToJsonSchema(getTeamMembersStatusTool.schema) as any;
  assert.deepEqual(schema.required, ["agent_ids"]);
  assert.equal(schema.properties.agent_ids.type, "array");
  assert.equal(schema.properties.agent_ids.minItems, 1);
});
