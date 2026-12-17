import assert from "node:assert/strict";
import test from "node:test";
import { teamSection } from "./prompt.ts";
import type { TeamAgentSummary, TeamToolRuntime } from "./types.ts";

function summary(patch: Partial<TeamAgentSummary> & { agentId: string; name: string }): TeamAgentSummary {
  return {
    chatAgentId: `tchat_${patch.agentId}`,
    role: "member",
    description: "",
    logo: null,
    teamId: "team_docs",
    teamName: "Docs crew",
    teamLogo: null,
    teamSize: 3,
    status: "idle",
    running: false,
    pendingTask: false,
    contextTokens: 0,
    contextWindow: null,
    updatedAt: 0,
    ...patch,
  };
}

function runtime(
  role: TeamToolRuntime["role"],
  roster: TeamAgentSummary[],
  agentId = "agent_ada",
): TeamToolRuntime {
  return {
    chatId: "chat_1",
    agentId,
    agentName: role === "ceo" ? "Atlas" : "Ada",
    role,
    teamName: role === "ceo" ? "Docs crew + Product crew" : "Docs crew",
    roster: async () => roster,
    statuses: async () => [],
    deliver: async () => [],
  };
}

const leader = summary({
  agentId: "agent_ada",
  name: "Ada",
  role: "leader",
  description: "Coordinates the docs team.",
});
const miles = summary({ agentId: "agent_miles", name: "Miles", description: "Writes and edits documentation." });
const grace = summary({ agentId: "agent_grace", name: "Grace", description: "Reviews every page before it ships." });
const ceo = summary({
  agentId: "ceo_atlas",
  name: "Atlas",
  role: "ceo",
  teamId: null,
  teamName: null,
  teamSize: 1,
  description: "Runs the whole organisation.",
});
const nova = summary({
  agentId: "agent_nova",
  name: "Nova",
  role: "leader",
  teamId: "team_product",
  teamName: "Product crew",
  teamSize: 2,
  description: "Leads the product team.",
});

const teamRoster = [leader, miles, grace];
// What each caller is scoped to by the manager: a leader sees its team plus the CEO, a CEO sees
// only the leaders of its teams.
const leaderRoster = [leader, miles, grace, ceo];
const ceoRoster = [ceo, leader, nova];

test("a member prompt teaches the team, the report and the stop rule", async () => {
  const prompt = await teamSection(runtime("member", teamRoster, "agent_miles"));
  assert.match(prompt, /member of the “Docs crew” team/);
  assert.match(prompt, /### Your role: team member/);
  // Teammates are listed with the ids the delegate tool needs, and never the agent itself.
  assert.match(prompt, /`agent_ada` — Ada \(leader, Docs crew\)/);
  assert.doesNotMatch(prompt, /`agent_miles` —/);
  assert.match(prompt, /delegate_task_or_send_message/);
  assert.match(prompt, /### How this team actually runs/);
  assert.match(prompt, /### The most important rule/);
  assert.match(prompt, /Never wait inside a turn/);
  assert.match(prompt, /Report once/);
  // The member knows when its own turn is over.
  assert.match(prompt, /\*\*Your turn ends when\*\* you have sent your report/);
});

test("a leader prompt adds the CEO it reports to and the coordination role", async () => {
  const prompt = await teamSection(runtime("leader", leaderRoster));
  assert.match(prompt, /leader of the “Docs crew” team/);
  assert.match(prompt, /### Your role: team leader/);
  assert.match(prompt, /\*\*Your turn ends when\*\* you have delegated/);
  assert.match(prompt, /`agent_miles` — Miles \(member, Docs crew\)/);
  assert.match(prompt, /`ceo_atlas` — Atlas \(CEO, organisation\)/);
  // The leader is not offered as its own delegate target.
  assert.doesNotMatch(prompt, /`agent_ada` —/);
  // A leader must not reach the other team's leader in a CEO chat.
  assert.doesNotMatch(prompt, /agent_nova/);
  assert.match(prompt, /send your combined result back to that agent/);
});

test("a CEO prompt lists only the team leaders it can delegate to", async () => {
  const prompt = await teamSection(runtime("ceo", ceoRoster, "ceo_atlas"));
  assert.match(prompt, /You are the CEO agent “Atlas” of Docs crew \+ Product crew/);
  assert.match(prompt, /### The team leaders you can delegate to/);
  assert.match(prompt, /`agent_ada` — Ada, leader of “Docs crew” \(3 agents\)/);
  assert.match(prompt, /`agent_nova` — Nova, leader of “Product crew” \(2 agents\)/);
  assert.doesNotMatch(prompt, /`agent_miles`/);
  assert.match(prompt, /### Your role: CEO/);
  assert.match(prompt, /\*\*Your turn ends when\*\* you have delegated/);
  assert.match(prompt, /You can only message team leaders/);
  assert.match(prompt, /answer the user once/);
});

test("every role gets the same event-driven contract and delegation protocol", async () => {
  const prompts = await Promise.all([
    teamSection(runtime("member", teamRoster, "agent_miles")),
    teamSection(runtime("leader", leaderRoster)),
    teamSection(runtime("ceo", ceoRoster, "ceo_atlas")),
  ]);
  for (const prompt of prompts) {
    // Why stopping works: the chain of separate runs, and the guarantee that a report wakes the agent.
    assert.match(prompt, /user → CEO → team leader → team member → report → team leader → report → CEO → user/);
    assert.match(prompt, /every arrow is a \*\*separate run of that agent\*\*/);
    assert.match(prompt, /ending your turn is exactly how a team agent/);
    // Every concrete way an agent waits is named and banned.
    assert.match(prompt, /sleep 30/);
    assert.match(prompt, /sleep 20; echo done/);
    assert.match(prompt, /while true; do/);
    assert.match(prompt, /tail -f/);
    assert.match(prompt, /calling `get_team_members_status` again on the same teammate/);
    assert.match(prompt, /sending "are you done\?", "status\?", "any update\?"/);
    assert.match(prompt, /A status check can never tell you anything new/);
    assert.match(prompt, /### Before every tool call/);
    assert.match(prompt, /### Delegating/);
    assert.match(prompt, /### Reporting back/);
    assert.match(prompt, /### Working as one team/);
    assert.match(prompt, /one-off check/);
    // The one legitimate sleep stays allowed, so agents do not stop waiting on their own processes.
    assert.match(prompt, /Allowed, because it is not waiting on a teammate/);
  }
});

test("long teammate descriptions are clipped and an empty roster is explained", async () => {
  const verbose = summary({
    agentId: "agent_verbose",
    name: "Verbose",
    description: "x".repeat(400),
  });
  const prompt = await teamSection(runtime("leader", [leader, verbose]));
  assert.match(prompt, /x{119}…/);
  const alone = await teamSection(runtime("member", [leader], "agent_ada"));
  assert.match(alone, /You have no teammates to message right now/);
});
