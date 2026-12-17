import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-teams-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../datadir/index.ts");
const { db } = await import("../db/index.ts");
const { repo } = await import("../db/repo.ts");
const { teamChatManager } = await import("./manager.ts");
const { createTeam, deleteTeam, getTeamAgentChat } = await import("./store.ts");
const { ensureAttachedFilesStore } = await import("../attachments/index.ts");

ensureDatadir();
await ensureAttachedFilesStore();
await db.init();
await teamChatManager.init();

after(async () => {
  await teamChatManager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

async function waitFor(check: () => Promise<boolean>, timeoutMs = 8000): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return false;
}

async function seedTeam() {
  return createTeam({
    name: "Docs crew",
    description: "Writes and reviews documentation.",
    enabled: true,
    agents: [
      {
        role: "leader",
        name: "Ada",
        description: "Plans the work.",
        systemPrompt: "You lead the team and delegate tasks.",
      },
      {
        role: "member",
        name: "Miles",
        description: "Writes the documentation.",
        systemPrompt: "You write documentation and report back to Ada.",
      },
      {
        role: "member",
        name: "Grace",
        description: "Reviews the documentation.",
        systemPrompt: "You review documentation and report back to Ada.",
      },
    ],
  });
}

test("a team chat gets one conversation per agent and no queue", async () => {
  const team = await seedTeam();
  const view = await teamChatManager.createChat(team.id);

  assert.equal(view.team?.id, team.id);
  assert.equal(view.session.teamId, team.id);
  assert.equal(view.session.status, "idle");
  assert.equal(view.agents.length, 3);
  assert.equal(view.agents[0].role, "leader");
  assert.ok(view.agents.every((agent) => agent.chatAgentId));
  assert.equal(view.session.queued, 0);

  const snapshot = await teamChatManager.snapshot(view.chat.id, view.agents[1].chatAgentId);
  assert.ok(snapshot);
  assert.deepEqual(snapshot!.messages, []);
  assert.equal(snapshot!.session.status, "idle");
});

test("a chat refuses to start for a paused team", async () => {
  const team = await createTeam({
    name: "Paused",
    description: "Not active yet.",
    enabled: false,
    agents: [{ role: "leader", name: "Ada", description: "Leads.", systemPrompt: "Lead." }],
  });
  await assert.rejects(() => teamChatManager.createChat(team.id), /Activate this multi-agent team/);
});

test("a delegation reaches the member with the leader's name and is remembered", async () => {
  const team = await seedTeam();
  const view = await teamChatManager.createChat(team.id);
  const leaderSummary = view.agents.find((agent) => agent.role === "leader")!;
  const memberSummary = view.agents.find((agent) => agent.role === "member")!;

  const leader = await teamChatManager.getOrLoad(leaderSummary.chatAgentId);
  assert.ok(leader);

  const results = await teamChatManager.deliver(leader!, [
    { agent_id: memberSummary.agentId, message: "Document the installer end to end." },
  ]);
  assert.equal(results.length, 1);
  assert.equal(results[0].agentId, memberSummary.agentId);
  assert.equal(results[0].delivered, "started");

  // The delegated task is recorded against the member's conversation.
  const memberRow = await getTeamAgentChat(memberSummary.chatAgentId);
  assert.equal(memberRow?.pendingReportTo, leaderSummary.chatAgentId);

  // No model is configured in this test root, so the run fails cleanly instead of hanging and
  // reports an actionable error instead of a silent idle.
  const failed = await waitFor(async () => {
    const snapshot = await teamChatManager.snapshot(view.chat.id, memberSummary.chatAgentId);
    return snapshot?.session.status === "error";
  });
  assert.equal(failed, true);
  const snapshot = await teamChatManager.snapshot(view.chat.id, memberSummary.chatAgentId);
  assert.match(String(snapshot?.session.error ?? ""), /No model configured/);
  // The delegated message is in the member's own transcript, marked with the leader's name.
  const delegated = snapshot!.messages.find((message) => message.fromName === "Ada");
  assert.ok(delegated, "the member must see the leader's message");
  assert.equal(delegated!.role, "user");
  assert.match(delegated!.text, /Document the installer/);

  // A failed run has nothing to report, so the task stays owed to the leader.
  const stillOwed = await getTeamAgentChat(memberSummary.chatAgentId);
  assert.equal(stillOwed?.pendingReportTo, leaderSummary.chatAgentId);
});

test("starting a message on a running agent appends it instead of queueing", async () => {
  const team = await seedTeam();
  const view = await teamChatManager.createChat(team.id);
  const leader = view.agents.find((agent) => agent.role === "leader")!;

  const first = await teamChatManager.start(view.chat.id, leader.chatAgentId, "Plan the release notes.");
  assert.equal(first.delivered, "started");

  const second = await teamChatManager.start(view.chat.id, leader.chatAgentId, "Also mention the installer.");
  assert.equal(second.delivered, "notified");

  const snapshot = await teamChatManager.snapshot(view.chat.id, leader.chatAgentId);
  assert.equal(snapshot!.session.queued, 0);
});

test("abort and clear reset one agent without touching the others", async () => {
  const team = await seedTeam();
  const view = await teamChatManager.createChat(team.id);
  const leader = view.agents.find((agent) => agent.role === "leader")!;

  await teamChatManager.start(view.chat.id, leader.chatAgentId, "Say hello.");
  await waitFor(async () => {
    const snapshot = await teamChatManager.snapshot(view.chat.id, leader.chatAgentId);
    return snapshot?.session.status === "error";
  });

  assert.equal(await teamChatManager.abort(view.chat.id, leader.chatAgentId), true);
  assert.equal(await teamChatManager.clear(view.chat.id, leader.chatAgentId), true);

  const cleared = await teamChatManager.snapshot(view.chat.id, leader.chatAgentId);
  assert.deepEqual(cleared!.messages, []);
  assert.equal(cleared!.lastSeq, 0);

  const other = await teamChatManager.snapshot(view.chat.id, view.agents[1].chatAgentId);
  assert.ok(other);
});

test("deleting a team removes its chats", async () => {
  const team = await seedTeam();
  const view = await teamChatManager.createChat(team.id);
  const chatIds = await deleteTeam(team.id);
  assert.deepEqual(chatIds, [view.chat.id]);
  assert.equal(await teamChatManager.getChat(view.chat.id), null);
  assert.ok(!(await repo.getSession(view.chat.id)));
});
