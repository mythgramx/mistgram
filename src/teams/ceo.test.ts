import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-ceo-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../datadir/index.ts");
const { db } = await import("../db/index.ts");
const { teamChatManager } = await import("./manager.ts");
const { createCeo, createTeam, deleteCeo, getCeo, listCeos, updateCeo } = await import("./store.ts");
const { ensureAttachedFilesStore } = await import("../attachments/index.ts");
const { delegationDirection, normalizeCeoTeamIds, reportReminder } = await import("./types.ts");

ensureDatadir();
await ensureAttachedFilesStore();
await db.init();
await teamChatManager.init();

after(async () => {
  await teamChatManager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

async function seedTeam(name: string, leader: string, members: string[]) {
  return createTeam({
    name,
    description: `${name} team.`,
    enabled: true,
    agents: [
      {
        role: "leader",
        name: leader,
        description: `Leads ${name}.`,
        systemPrompt: `You lead ${name} and report the result back.`,
      },
      ...members.map((member) => ({
        role: "member" as const,
        name: member,
        description: `${member} works on ${name}.`,
        systemPrompt: `You work on ${name} and report to ${leader}.`,
      })),
    ],
  });
}

test("a CEO needs a name, description, prompt and at least one team", async () => {
  const team = await seedTeam("Writers", "Ada", ["Miles"]);
  await assert.rejects(
    createCeo({ name: "", description: "x", systemPrompt: "y", teamIds: [team.id] }),
    /name/i,
  );
  await assert.rejects(
    createCeo({ name: "Nova", description: "", systemPrompt: "y", teamIds: [team.id] }),
    /responsible/i,
  );
  await assert.rejects(
    createCeo({ name: "Nova", description: "x", systemPrompt: "", teamIds: [team.id] }),
    /system prompt/i,
  );
  await assert.rejects(
    createCeo({ name: "Nova", description: "x", systemPrompt: "y", teamIds: [] }),
    /at least one multi-agent team/i,
  );
  await assert.rejects(
    createCeo({ name: "Nova", description: "x", systemPrompt: "y", teamIds: ["team_missing"] }),
    /no longer exists/i,
  );
});

test("a CEO stores the teams it controls, in selection order", async () => {
  const docs = await seedTeam("Docs", "Ada", ["Miles"]);
  const research = await seedTeam("Research", "Theo", ["Iris"]);

  const ceo = await createCeo({
    name: "Nova",
    description: "Coordinates every team.",
    systemPrompt: "You are the CEO and delegate to team leaders.",
    teamIds: [research.id, docs.id],
  });

  assert.equal(ceo.name, "Nova");
  assert.deepEqual(
    ceo.teams.map((team) => team.name),
    ["Research", "Docs"],
  );
  assert.deepEqual((await listCeos()).map((entry) => entry.id), [ceo.id]);

  const updated = await updateCeo(ceo.id, { teamIds: [docs.id], description: "Docs only." });
  assert.deepEqual(updated.teams.map((team) => team.id), [docs.id]);
  assert.equal(updated.description, "Docs only.");

  assert.equal((await getCeo(ceo.id))?.teams.length, 1);
});

test("a CEO chat holds the CEO, every leader and every member", async () => {
  const docs = await seedTeam("Docs", "Ada", ["Miles", "Grace"]);
  const research = await seedTeam("Research", "Theo", ["Iris"]);
  const ceo = await createCeo({
    name: "Nova",
    description: "Coordinates every team.",
    systemPrompt: "You are the CEO.",
    teamIds: [docs.id, research.id],
  });

  const view = await teamChatManager.createCeoChat(ceo.id);
  assert.equal(view.ceo?.id, ceo.id);
  assert.ok(!view.team);
  assert.equal(view.teams?.length, 2);
  assert.equal(view.agents.length, 1 + 3 + 2);
  assert.equal(view.agents[0].role, "ceo");
  assert.equal(view.agents[0].agentId, ceo.id);
  assert.ok(view.agents[0].chatAgentId);

  const leaders = view.agents.filter((agent) => agent.role === "leader");
  assert.deepEqual(leaders.map((agent) => agent.name), ["Ada", "Theo"]);
  assert.deepEqual(leaders.map((agent) => agent.teamName), ["Docs", "Research"]);
  const members = view.agents.filter((agent) => agent.role === "member");
  assert.deepEqual(members.map((agent) => agent.name), ["Miles", "Grace", "Iris"]);
  assert.ok(members.every((agent) => agent.teamId));

  // The CEO reaches the leaders only; a leader reaches its own team plus the CEO; a member
  // reaches its own team only.
  const ceoRoster = await teamChatManager.roster(view.chat.id, ceo.id);
  assert.deepEqual(ceoRoster.map((agent) => agent.name), ["Ada", "Theo"]);
  const adaRoster = await teamChatManager.roster(view.chat.id, leaders[0].agentId);
  assert.deepEqual(adaRoster.map((agent) => agent.name), ["Ada", "Miles", "Grace", "Nova"]);
  assert.equal(adaRoster.at(-1)?.role, "ceo");
  const milesRoster = await teamChatManager.roster(view.chat.id, members[0].agentId);
  assert.deepEqual(milesRoster.map((agent) => agent.name), ["Ada", "Miles", "Grace"]);

  // The chat is a normal session row, tagged with the CEO.
  assert.equal(view.session.ceoId, ceo.id);
  assert.equal(view.session.teamId, null);
});

test("deleting a CEO removes its chats but keeps the teams", async () => {
  const team = await seedTeam("Docs", "Ada", ["Miles"]);
  const ceo = await createCeo({
    name: "Nova",
    description: "Coordinates every team.",
    systemPrompt: "You are the CEO.",
    teamIds: [team.id],
  });
  const view = await teamChatManager.createCeoChat(ceo.id);

  const chatIds = await deleteCeo(ceo.id);
  assert.deepEqual(chatIds, [view.chat.id]);
  assert.equal(await getCeo(ceo.id), null);
  assert.equal(await teamChatManager.getChat(view.chat.id), null);
  const { getTeam } = await import("./store.ts");
  assert.ok(await getTeam(team.id));
});

test("delegation direction follows the hierarchy", () => {
  assert.equal(delegationDirection("ceo", "leader"), "down");
  assert.equal(delegationDirection("leader", "member"), "down");
  assert.equal(delegationDirection("leader", "ceo"), "up");
  assert.equal(delegationDirection("member", "leader"), "up");
  assert.equal(delegationDirection("member", "member"), "peer");
});

test("a leader that never reports is reminded to answer the CEO", () => {
  const text = reportReminder("Nova", "Write the release notes.", "the CEO");
  assert.match(text, /delegated by the CEO \(Nova\)/);
  assert.match(text, /release notes/);
  assert.match(text, /send your result, findings and any blockers to the CEO \(Nova\)/);
});

test("CEO team ids are de-duplicated and trimmed", () => {
  assert.deepEqual(normalizeCeoTeamIds([" team_a ", "team_a", "team_b"]), ["team_a", "team_b"]);
  assert.throws(() => normalizeCeoTeamIds("team_a"), /at least one/i);
});
