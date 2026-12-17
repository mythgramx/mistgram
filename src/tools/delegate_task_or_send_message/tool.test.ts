import { test } from "node:test";
import assert from "node:assert/strict";
import type { ToolContext } from "../types.ts";
import type { TeamAgentSummary, TeamDelivery, TeamToolRuntime } from "../../teams/types.ts";
import { delegateTaskOrSendMessageTool } from "./tool.ts";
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
    agentId: "agent_editor",
    chatAgentId: "tchat_editor",
    name: "Grace",
    role: "member",
    description: "Reviews the documentation.",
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
    pendingTask: false,
    contextTokens: 0,
    contextWindow: 128000,
    updatedAt: 0,
  },
];

function runtime(
  deliver: TeamToolRuntime["deliver"] = async (messages): Promise<TeamDelivery[]> =>
    messages.map((message) => {
      const target = ROSTER.find((agent) => agent.agentId === message.agent_id)!;
      return {
        agentId: target.agentId,
        name: target.name,
        status: target.status,
        delivered: target.running ? "notified" : "started",
      };
    }),
): TeamToolRuntime {
  return {
    chatId: "chat_1",
    agentId: "agent_leader",
    agentName: "Ada",
    role: "leader",
    teamName: "Docs crew",
    roster: async () => ROSTER,
    statuses: async (ids) => ROSTER.filter((agent) => ids.includes(agent.agentId)),
    deliver,
  };
}

function ctx(team?: TeamToolRuntime): ToolContext {
  return { workspace: "/tmp", sessionId: "s", signal: new AbortController().signal, model: {}, team };
}

test("delegate_task_or_send_message is unavailable outside a team run", async () => {
  const res: any = await delegateTaskOrSendMessageTool.execute(
    { messages: [{ agent_id: "agent_writer", message: "hi" }] },
    ctx(),
  );
  assert.equal(res.isError, true);
  assert.match(res.output, /multi-agent team/);
});

test("delegate_task_or_send_message delivers to several members and reports how", async () => {
  const sent: { agent_id: string; message: string }[][] = [];
  const res: any = await delegateTaskOrSendMessageTool.execute(
    {
      messages: [
        { agent_id: "agent_writer", message: "Document the installer." },
        { agent_id: "agent_editor", message: "Review the outline." },
      ],
    },
    ctx(runtime(async (messages) => {
      sent.push(messages);
      return messages.map((message) => ({
        agentId: message.agent_id,
        name: ROSTER.find((agent) => agent.agentId === message.agent_id)!.name,
        status: "running" as const,
        delivered: "notified" as const,
      }));
    })),
  );
  assert.notEqual(res.isError, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].length, 2);
  assert.match(res.output, /Delivered 2 messages/);
  assert.match(res.output, /next tool results/);
});

test("delegate_task_or_send_message reports a started run", async () => {
  const res: any = await delegateTaskOrSendMessageTool.execute(
    { messages: [{ agent_id: "agent_writer", message: "Start now." }] },
    ctx(runtime(async (messages) => messages.map((message) => ({
      agentId: message.agent_id,
      name: "Miles",
      status: "idle" as const,
      delivered: "started" as const,
    })))),
  );
  assert.notEqual(res.isError, true);
  assert.match(res.output, /started working on it/);
});

test("delegate_task_or_send_message rejects unknown ids and self messages", async () => {
  const unknown: any = await delegateTaskOrSendMessageTool.execute(
    { messages: [{ agent_id: "agent_ghost", message: "hi" }] },
    ctx(runtime()),
  );
  assert.equal(unknown.isError, true);
  assert.match(unknown.output, /Unknown agent ID/);

  const self: any = await delegateTaskOrSendMessageTool.execute(
    { messages: [{ agent_id: "agent_leader", message: "hi" }] },
    ctx(runtime()),
  );
  assert.equal(self.isError, true);
  assert.match(self.output, /cannot delegate a task to itself/);
});

test("delegate_task_or_send_message keeps the documented JSON schema", () => {
  const schema = zodToJsonSchema(delegateTaskOrSendMessageTool.schema) as any;
  assert.deepEqual(schema.required, ["messages"]);
  assert.equal(schema.properties.messages.type, "array");
  assert.equal(schema.properties.messages.minItems, 1);
  assert.deepEqual(schema.properties.messages.items.required, ["agent_id", "message"]);
  assert.notEqual(delegateTaskOrSendMessageTool.readOnly, true);
});
