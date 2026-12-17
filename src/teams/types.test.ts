import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeTeamAgents,
  normalizeTeamName,
  reportReminder,
  shouldRemindReport,
} from "./types.ts";

const leader = {
  role: "leader" as const,
  name: "Ada",
  description: "Plans the work.",
  systemPrompt: "You lead the team.",
};

const member = (name: string) => ({
  role: "member" as const,
  name,
  description: `${name} writes documentation.`,
  systemPrompt: `You are ${name}.`,
});

test("normalizeTeamAgents keeps the leader first and preserves ids", () => {
  const agents = normalizeTeamAgents([
    member("Miles"),
    { ...leader, id: "agent_ada" },
    member("Grace"),
  ]);
  assert.equal(agents.length, 3);
  assert.equal(agents[0].role, "leader");
  assert.equal(agents[0].id, "agent_ada");
  assert.deepEqual(
    agents.slice(1).map((agent) => agent.name),
    ["Miles", "Grace"],
  );
});

test("normalizeTeamAgents accepts a leader-only team", () => {
  const agents = normalizeTeamAgents([leader]);
  assert.equal(agents.length, 1);
  assert.equal(agents[0].role, "leader");
});

test("normalizeTeamAgents rejects missing leaders, duplicate names and duplicate ids", () => {
  assert.throws(() => normalizeTeamAgents([member("Miles")]), /exactly one leader/);
  assert.throws(
    () => normalizeTeamAgents([leader, { ...member("Ada") }]),
    /cannot share the name/,
  );
  assert.throws(
    () =>
      normalizeTeamAgents([
        { ...leader, id: "agent_same" },
        { ...member("Miles"), id: "agent_same" },
      ]),
    /Duplicate agent id/,
  );
});

test("normalizeTeamAgents requires a name, description and system prompt per agent", () => {
  assert.throws(() => normalizeTeamAgents([{ ...leader, name: "  " }]), /give the leader a name/i);
  assert.throws(() => normalizeTeamAgents([{ ...leader, description: "" }]), /describe what the leader/i);
  assert.throws(() => normalizeTeamAgents([{ ...leader, systemPrompt: "" }]), /system prompt for the leader/i);
  assert.throws(() => normalizeTeamAgents([{ ...leader, role: "boss" }]), /role/);
});

test("normalizeTeamName trims and rejects an empty name", () => {
  assert.equal(normalizeTeamName("  Docs   crew "), "Docs crew");
  assert.throws(() => normalizeTeamName("   "), /name/);
});

test("shouldRemindReport fires once, only for an unfinished report", () => {
  assert.equal(
    shouldRemindReport({ pendingReportTo: "tchat_leader", reportedSinceDelegate: false, status: "idle" }),
    true,
  );
  assert.equal(
    shouldRemindReport({ pendingReportTo: "tchat_leader", reportedSinceDelegate: true, status: "idle" }),
    false,
  );
  assert.equal(
    shouldRemindReport({ pendingReportTo: null, reportedSinceDelegate: false, status: "idle" }),
    false,
  );
  assert.equal(
    shouldRemindReport({ pendingReportTo: "tchat_leader", reportedSinceDelegate: false, status: "running" }),
    false,
  );
});

test("reportReminder names the leader and clips the task", () => {
  const text = reportReminder("Ada", "Document the installer end to end.");
  assert.match(text, /team leader \(Ada\)/);
  assert.match(text, /Document the installer/);
  assert.match(text, /delegate_task_or_send_message/);
});
