import test from "node:test";
import assert from "node:assert/strict";
import { eventsToConversation, materialize, memoryContextFor, type StoredEvent } from "./events.ts";

function events(rows: [string, unknown][]): StoredEvent[] {
  return rows.map(([type, data], index) => ({
    seq: index + 1,
    type,
    data: JSON.stringify(data),
    ts: 1_700_000_000_000 + index,
  }));
}

const base: [string, unknown][] = [
  ["user_message", { messageId: "u1", text: "connect a server" }],
  ["message_start", { messageId: "a1", role: "assistant" }],
  [
    "tool_call",
    {
      messageId: "a1",
      toolCallId: "t1",
      name: "connect_remote_mcp",
      args: JSON.stringify({ mcp_server_name: "Weather" }),
    },
  ],
];

test("mcp_connect keeps the connect card state across a snapshot", () => {
  const messages = materialize(
    events([
      ...base,
      [
        "mcp_connect",
        {
          toolCallId: "t1",
          server: { id: "srv1", name: "Weather", kind: "remote", logo: null, url: "https://mcp.example.com/mcp" },
          url: "https://auth.example.com/authorize?state=abc",
          status: "pending",
        },
      ],
    ]),
  );

  const call = messages.flatMap((message) => message.toolCalls ?? [])[0];
  assert.ok(call);
  assert.equal(call.name, "connect_remote_mcp");
  assert.deepEqual(call.mcp, {
    id: "srv1",
    name: "Weather",
    kind: "remote",
    logo: null,
    url: "https://auth.example.com/authorize?state=abc",
    status: "pending",
    message: undefined,
  });
});

test("the latest mcp_connect status wins and failures carry their message", () => {
  const messages = materialize(
    events([
      ...base,
      [
        "mcp_connect",
        { toolCallId: "t1", server: { id: "srv1", name: "Weather", kind: "remote" }, status: "pending", url: "https://auth" },
      ],
      [
        "mcp_connect",
        {
          toolCallId: "t1",
          server: { id: "srv1", name: "Weather", kind: "remote" },
          status: "failed",
          message: "401 Unauthorized",
        },
      ],
      ["tool_result", { toolCallId: "t1", name: "connect_remote_mcp", output: "status=error", isError: true }],
    ]),
  );

  const call = messages.flatMap((message) => message.toolCalls ?? [])[0];
  assert.equal(call?.status, "error");
  assert.equal(call?.mcp?.status, "failed");
  assert.equal(call?.mcp?.message, "401 Unauthorized");
  // A failed update without a URL keeps the one from the pending event.
  assert.equal(call?.mcp?.url, "https://auth");
});

test("mcp_connect for an unknown tool call is ignored", () => {
  const messages = materialize(
    events([
      ...base,
      ["mcp_connect", { toolCallId: "missing", server: { id: "x", name: "X", kind: "local" }, status: "connected" }],
    ]),
  );
  const call = messages.flatMap((message) => message.toolCalls ?? [])[0];
  assert.ok(call);
  assert.equal(call.mcp, undefined);
});

test("memory_context stays out of the transcript but returns in the model conversation", () => {
  const rows = events([
    ["memory_context", { messageId: "u1", text: "[Persistent memory]\n## MEMORY.md\nstack: node" }],
    ["user_message", { messageId: "u1", text: "what is the stack?" }],
    ["message_start", { messageId: "a1", role: "assistant" }],
    ["text_delta", { messageId: "a1", text: "Node." }],
  ]);

  const messages = materialize(rows);
  assert.deepEqual(
    messages.map((message) => message.role),
    ["user", "assistant"],
  );
  assert.equal(messages[0].text, "what is the stack?");

  const conversation = eventsToConversation(rows);
  assert.equal(conversation.length, 2);
  assert.equal(conversation[0].role, "user");
  assert.match(String(conversation[0].content), /what is the stack\?/);
  assert.match(String(conversation[0].content), /## MEMORY\.md/);
});

test("memory_context is only attached to the message it was recorded for", () => {
  const rows = events([
    ["memory_context", { messageId: "u1", text: "[Persistent memory]\nfirst" }],
    ["user_message", { messageId: "u1", text: "one" }],
    ["message_start", { messageId: "a1", role: "assistant" }],
    ["text_delta", { messageId: "a1", text: "ok" }],
    ["message_end", { messageId: "a1" }],
    ["user_message", { messageId: "u2", text: "two" }],
  ]);

  const conversation = eventsToConversation(rows);
  const users = conversation.filter((message) => message.role === "user");
  assert.equal(users.length, 2);
  assert.match(String(users[0].content), /\[Persistent memory\]/);
  assert.equal(String(users[1].content).includes("[Persistent memory]"), false);
  assert.equal(memoryContextFor(rows, "u2"), "");
});
