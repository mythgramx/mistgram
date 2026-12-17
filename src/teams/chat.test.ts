import test from "node:test";
import assert from "node:assert/strict";
import { TeamAgentChat } from "./chat.ts";
import { materialize } from "../session/events.ts";
import type { TeamAgentChatRecord } from "./types.ts";

function record(): TeamAgentChatRecord {
  return {
    id: "tchat_test",
    chatId: "chat_test",
    agentId: "agent_member",
    role: "member",
    status: "idle",
    workspace: "/tmp",
    providerId: null,
    modelId: null,
    contextWindow: 128000,
    createdAt: 0,
    updatedAt: 0,
    lastSeq: 0,
    persistedSeq: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    contextTokens: 0,
    error: null,
    pendingReportTo: null,
    pendingTask: null,
  };
}

test("a message from a teammate is stored as a user turn with its sender", () => {
  const chat = new TeamAgentChat(record(), "Miles");
  const id = chat.pushUserMessage("Draft the install guide.", [], "", {
    fromAgentId: "agent_leader",
    fromName: "Ada",
  });

  const messages = materialize(chat.pending);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].id, id);
  assert.equal(messages[0].role, "user");
  assert.equal(messages[0].fromAgentId, "agent_leader");
  assert.equal(messages[0].fromName, "Ada");
  assert.equal(messages[0].text, "Draft the install guide.");
  assert.match(String(chat.conversation.at(-1)?.content), /\[Message from Ada\]/);
});

test("a user message has no sender tag", () => {
  const chat = new TeamAgentChat(record(), "Miles");
  chat.pushUserMessage("Hello there.");
  const messages = materialize(chat.pending);
  assert.equal(messages[0].fromName, undefined);
  assert.equal(messages[0].text, "Hello there.");
});

test("notifications wait for the next tool results instead of queueing a turn", () => {
  const chat = new TeamAgentChat(record(), "Miles");
  chat.notify({ fromAgentId: "agent_leader", fromName: "Ada", text: "Any update?" });
  assert.equal(chat.queueSnapshot().length, 0);
  const drained = chat.takeNotifications();
  assert.deepEqual(drained, [{ fromAgentId: "agent_leader", fromName: "Ada", text: "Any update?" }]);
  assert.deepEqual(chat.takeNotifications(), []);
});
