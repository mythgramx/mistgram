import test from "node:test";
import assert from "node:assert/strict";
import type { ChatMessage } from "../providers/types.ts";
import { eventsToConversation, readContextState } from "../session/events.ts";
import {
  CONTEXT_SUMMARY_HEADER,
  contextSummaryMessage,
  estimateConversationTokens,
  latestUserIndex,
  splitConversation,
  splitForCompaction,
} from "./shared.ts";
import { planSlidingRemoval, slideConversation } from "./sliding/index.ts";
import { DEFAULT_CONTEXT_SETTINGS, manageContext, type ManageContextInput } from "./index.ts";

function user(text: string): ChatMessage {
  return { role: "user", content: text };
}

function assistant(text: string): ChatMessage {
  return { role: "assistant", content: text };
}

function big(text: string, size = 400): ChatMessage {
  return { role: "assistant", content: text.repeat(size) };
}

function tool(id: string, content: string): ChatMessage {
  return { role: "tool", tool_call_id: id, content };
}

test("latestUserIndex ignores trailing tool/image messages", () => {
  const messages = [
    user("first"),
    assistant("answer"),
    user("latest request"),
    assistant("work"),
    { role: "user" as const, content: [{ type: "image_url" as const, image_url: { url: "data:x" } }] },
  ];
  assert.equal(latestUserIndex(messages), 2);
});

test("latestUserIndex ignores the synthetic vision user message", () => {
  const messages = [
    user("first"),
    assistant("answer"),
    user("latest request"),
    assistant("work"),
    {
      role: "user" as const,
      content: [
        { type: "text" as const, text: "Image returned by read_image:" },
        { type: "image_url" as const, image_url: { url: "data:x" } },
      ],
    },
  ];
  assert.equal(latestUserIndex(messages), 2);
  assert.equal(splitConversation(messages).tailStart, 2);
});

test("splitConversation protects the latest user turn", () => {
  const messages = [user("old"), assistant("a"), user("new"), assistant("b")];
  const split = splitConversation(messages);
  assert.equal(split.latestUserIndex, 2);
  assert.equal(split.removeStart, 0);
  assert.equal(split.removeEnd, 2);
  assert.equal(split.removable.length, 2);
  assert.deepEqual(split.tail, [messages[2], messages[3]]);
  assert.equal(split.keptLatestUser, null);
});

test("splitConversation keeps the newest prompt and trims old tool iterations", () => {
  const messages = [user("task"), big("a"), tool("t1", "r1"), big("b"), tool("t2", "r2"), assistant("done")];
  const split = splitConversation(messages);
  assert.equal(split.latestUserIndex, 0);
  assert.equal(split.removeStart, 1);
  assert.equal(split.removable.length, 4);
  assert.equal(split.keptLatestUser?.content, "task");
  assert.deepEqual(split.tail, [messages[5]]);
});

test("splitForCompaction keeps the latest prompt and the newest tool block", () => {
  const messages = [user("old"), big("old answer"), user("latest"), assistant("tool"), tool("t1", "r1")];
  const split = splitForCompaction(messages);
  assert.equal(split.latestUserIndex, 2);
  assert.equal(split.removeStart, 0);
  assert.equal(split.removable.length, 3);
  assert.equal(split.keptLatestUser?.content, "latest");
  assert.deepEqual(split.tail, [messages[3], messages[4]]);
});

test("splitForCompaction trims older tool iterations in one long turn", () => {
  const messages = [user("task"), big("a1"), tool("t1", "r1"), big("a2"), tool("t2", "r2")];
  const split = splitForCompaction(messages);
  assert.equal(split.latestUserIndex, 0);
  assert.equal(split.removable.length, 3);
  assert.equal(split.keptLatestUser?.content, "task");
  assert.deepEqual(split.tail, [messages[3], messages[4]]);
});

test("splitForCompaction only replaces a previous summary before the latest prompt", () => {
  const messages = [contextSummaryMessage("previous summary"), user("latest")];
  const split = splitForCompaction(messages);
  assert.equal(split.latestUserIndex, 1);
  assert.equal(split.removable.length, 1);
  assert.equal(split.keptLatestUser, null);
  assert.deepEqual(split.tail, [messages[1]]);
});

test("planSlidingRemoval never removes the protected tail and cuts on turn boundaries", () => {
  const messages = [user("one"), big("x"), user("two"), big("y"), user("latest")];
  const split = splitConversation(messages);
  assert.equal(split.latestUserIndex, 4);
  const cut = planSlidingRemoval(split.removable, 10, "user");
  assert.equal(cut, 2);
  assert.equal(split.removable[cut].role, "user");
  assert.equal(split.removable[cut].content, "two");
});

test("planSlidingRemoval groups tool iterations at assistant boundaries", () => {
  const messages = [user("task"), big("a"), tool("t1", "r1"), big("b"), tool("t2", "r2"), assistant("done")];
  const split = splitConversation(messages);
  const cut = planSlidingRemoval(split.removable, 10, "assistant");
  assert.equal(cut, 2);
  assert.equal(split.removable[cut].role, "assistant");
});

test("slideConversation removes about the requested share but keeps the latest input", () => {
  const messages = [user("one"), big("a"), user("two"), big("b"), user("latest")];
  const before = estimateConversationTokens(messages, "system");
  const result = slideConversation({ messages, system: "system", removePercent: 30 });
  assert.equal(result.changed, true);
  assert.ok(result.removedCount >= 2);
  assert.equal(result.messages[result.messages.length - 1].content, "latest");
  assert.ok(result.afterTokens < before);
});

test("slideConversation removes every removable turn when the target needs it", () => {
  const messages = [user("old"), assistant("old answer"), user("latest")];
  const result = slideConversation({ messages, system: "", removePercent: 100 });
  assert.equal(result.changed, true);
  assert.deepEqual(result.messages, [messages[2]]);
});

test("slideConversation does nothing when only the latest turn exists", () => {
  const messages = [user("latest"), assistant("answer")];
  const result = slideConversation({ messages, system: "", removePercent: 30 });
  assert.equal(result.changed, false);
  assert.equal(result.messages, messages);
});

function contextInput(messages: ChatMessage[]): ManageContextInput {
  return {
    sessionId: "session-test",
    parentKind: "chat",
    parentId: "session-test",
    messages,
    system: "system prompt",
    contextWindow: 1_000,
    workspace: "/tmp",
    provider: { id: "test", name: "Test", baseUrl: "http://127.0.0.1:1/v1" },
    model: { id: "test-model", contextWindow: 1_000 },
  };
}

test("manageContext does nothing when the method is off", async () => {
  const messages = [user("old"), assistant("answer"), user("latest")];
  const result = await manageContext({
    ...contextInput(messages),
    settings: { ...DEFAULT_CONTEXT_SETTINGS, method: "off" },
  });
  assert.equal(result.changed, false);
  assert.equal(result.messages, messages);
});

test("manageContext does nothing below the sliding threshold", async () => {
  const messages = [user("old"), assistant("answer"), user("latest")];
  const result = await manageContext({
    ...contextInput(messages),
    settings: { ...DEFAULT_CONTEXT_SETTINGS, method: "sliding", slidingThreshold: 99 },
  });
  assert.equal(result.changed, false);
});

test("manageContext slides old turns when the sliding threshold is crossed", async () => {
  const messages = [user("old"), big("old answer"), user("latest")];
  const result = await manageContext({
    ...contextInput(messages),
    settings: {
      ...DEFAULT_CONTEXT_SETTINGS,
      method: "sliding",
      slidingThreshold: 90,
      slidingRemovePercent: 30,
    },
  });
  assert.equal(result.changed, true);
  assert.equal(result.method, "sliding");
  assert.ok(result.removedCount && result.removedCount > 0);
  assert.equal(result.messages[result.messages.length - 1].content, "latest");
});

test("contextSummaryMessage carries the summary and a stable header", () => {
  const message = contextSummaryMessage("  did the thing  ");
  assert.equal(message.role, "user");
  assert.equal(message.content, `${CONTEXT_SUMMARY_HEADER}\ndid the thing`);
});

test("eventsToConversation replays compaction and sliding by removing the old prefix", () => {
  const events = [
    { seq: 1, type: "user_message", data: JSON.stringify({ messageId: "u1", text: "old" }), ts: 1 },
    { seq: 2, type: "message_start", data: JSON.stringify({ messageId: "a1", role: "assistant" }), ts: 2 },
    { seq: 3, type: "text_delta", data: JSON.stringify({ messageId: "a1", text: "old answer" }), ts: 3 },
    { seq: 4, type: "message_end", data: JSON.stringify({ messageId: "a1" }), ts: 4 },
    { seq: 5, type: "user_message", data: JSON.stringify({ messageId: "u2", text: "latest" }), ts: 5 },
    {
      seq: 6,
      type: "context_compacted",
      data: JSON.stringify({
        summary: "summary text",
        summaryMessage: `${CONTEXT_SUMMARY_HEADER}\nsummary text`,
        removedCount: 2,
        removeStart: 0,
        runId: "ctx_1",
      }),
      ts: 6,
    },
    { seq: 7, type: "message_start", data: JSON.stringify({ messageId: "a2", role: "assistant" }), ts: 7 },
    { seq: 8, type: "text_delta", data: JSON.stringify({ messageId: "a2", text: "new answer" }), ts: 8 },
  ];

  const conversation = eventsToConversation(events);
  assert.equal(conversation.length, 3);
  assert.match(String(conversation[0].content), /summary text/);
  assert.equal(conversation[1].content, "latest");
  assert.equal(conversation[2].content, "new answer");
});

test("eventsToConversation replays sliding removals", () => {
  const events = [
    { seq: 1, type: "user_message", data: JSON.stringify({ messageId: "u1", text: "old" }), ts: 1 },
    { seq: 2, type: "message_start", data: JSON.stringify({ messageId: "a1", role: "assistant" }), ts: 2 },
    { seq: 3, type: "text_delta", data: JSON.stringify({ messageId: "a1", text: "old answer" }), ts: 3 },
    { seq: 4, type: "message_end", data: JSON.stringify({ messageId: "a1" }), ts: 4 },
    { seq: 5, type: "user_message", data: JSON.stringify({ messageId: "u2", text: "latest" }), ts: 5 },
    { seq: 6, type: "context_sliding", data: JSON.stringify({ removedCount: 2 }), ts: 6 },
    { seq: 7, type: "message_start", data: JSON.stringify({ messageId: "a2", role: "assistant" }), ts: 7 },
    { seq: 8, type: "text_delta", data: JSON.stringify({ messageId: "a2", text: "new answer" }), ts: 8 },
  ];

  const conversation = eventsToConversation(events);
  assert.equal(conversation.length, 2);
  assert.equal(conversation[0].content, "latest");
  assert.equal(conversation[1].content, "new answer");
});

test("eventsToConversation keeps the latest input when compaction trims a tool loop", () => {
  const events = [
    { seq: 1, type: "user_message", data: JSON.stringify({ messageId: "u1", text: "task" }), ts: 1 },
    { seq: 2, type: "message_start", data: JSON.stringify({ messageId: "a1", role: "assistant" }), ts: 2 },
    {
      seq: 3,
      type: "tool_call",
      data: JSON.stringify({ messageId: "a1", toolCallId: "t1", name: "file_list", args: "{}" }),
      ts: 3,
    },
    { seq: 4, type: "tool_result", data: JSON.stringify({ toolCallId: "t1", output: "r1" }), ts: 4 },
    { seq: 5, type: "message_start", data: JSON.stringify({ messageId: "a2", role: "assistant" }), ts: 5 },
    {
      seq: 6,
      type: "tool_call",
      data: JSON.stringify({ messageId: "a2", toolCallId: "t2", name: "file_list", args: "{}" }),
      ts: 6,
    },
    { seq: 7, type: "tool_result", data: JSON.stringify({ toolCallId: "t2", output: "r2" }), ts: 7 },
    {
      seq: 8,
      type: "context_compacted",
      data: JSON.stringify({
        summary: "summary text",
        summaryMessage: `${CONTEXT_SUMMARY_HEADER}\nsummary text`,
        removedCount: 3,
        removeStart: 0,
        keptLatestUserIndex: 0,
        runId: "ctx_2",
      }),
      ts: 8,
    },
    { seq: 9, type: "message_start", data: JSON.stringify({ messageId: "a3", role: "assistant" }), ts: 9 },
    { seq: 10, type: "text_delta", data: JSON.stringify({ messageId: "a3", text: "done" }), ts: 10 },
  ];

  const conversation = eventsToConversation(events);
  assert.deepEqual(
    conversation.map((message) => message.role),
    ["user", "user", "assistant", "tool", "assistant"],
  );
  assert.match(String(conversation[0].content), /summary text/);
  assert.equal(conversation[1].content, "task");
  assert.equal(conversation[4].content, "done");
});

test("eventsToConversation keeps the latest input when sliding trims a tool loop", () => {
  const events = [
    { seq: 1, type: "user_message", data: JSON.stringify({ messageId: "u1", text: "task" }), ts: 1 },
    { seq: 2, type: "message_start", data: JSON.stringify({ messageId: "a1", role: "assistant" }), ts: 2 },
    {
      seq: 3,
      type: "tool_call",
      data: JSON.stringify({ messageId: "a1", toolCallId: "t1", name: "file_list", args: "{}" }),
      ts: 3,
    },
    { seq: 4, type: "tool_result", data: JSON.stringify({ toolCallId: "t1", output: "r1" }), ts: 4 },
    { seq: 5, type: "message_start", data: JSON.stringify({ messageId: "a2", role: "assistant" }), ts: 5 },
    {
      seq: 6,
      type: "tool_call",
      data: JSON.stringify({ messageId: "a2", toolCallId: "t2", name: "file_list", args: "{}" }),
      ts: 6,
    },
    { seq: 7, type: "tool_result", data: JSON.stringify({ toolCallId: "t2", output: "r2" }), ts: 7 },
    { seq: 8, type: "context_sliding", data: JSON.stringify({ removedCount: 2, removeStart: 1 }), ts: 8 },
    { seq: 9, type: "message_start", data: JSON.stringify({ messageId: "a3", role: "assistant" }), ts: 9 },
    { seq: 10, type: "text_delta", data: JSON.stringify({ messageId: "a3", text: "done" }), ts: 10 },
  ];

  const conversation = eventsToConversation(events);
  assert.deepEqual(
    conversation.map((message) => message.role),
    ["user", "assistant", "tool", "assistant"],
  );
  assert.equal(conversation[0].content, "task");
  assert.equal(conversation[3].content, "done");
});

test("readContextState restores the trigger size and the last compaction", () => {
  const last = {
    action: "compaction" as const,
    beforeTokens: 1_000,
    afterTokens: 300,
    window: 1_000,
    at: 5,
    runId: "ctx_test",
  };
  const state = readContextState([
    { seq: 1, type: "context_usage", data: JSON.stringify({ tokens: 900, contextWindow: 1_000 }), ts: 1 },
    {
      seq: 2,
      type: "context",
      data: JSON.stringify({
        action: "compacting",
        method: "compaction",
        runId: "ctx_test",
        beforeTokens: 1_000,
        afterTokens: 1_000,
        removedMessages: 2,
        threshold: 90,
      }),
      ts: 2,
    },
    {
      seq: 3,
      type: "context_compacted",
      data: JSON.stringify({
        summary: "summary",
        summaryMessage: "summary",
        removedCount: 2,
        runId: "ctx_test",
        beforeTokens: 1_000,
        afterTokens: 300,
        threshold: 90,
      }),
      ts: 3,
    },
    {
      seq: 4,
      type: "context_usage",
      data: JSON.stringify({
        tokens: 300,
        contextWindow: 1_000,
        beforeTokens: 1_000,
        afterTokens: 300,
        action: "compaction",
        busy: false,
        last,
      }),
      ts: 4,
    },
    { seq: 5, type: "status", data: JSON.stringify({ status: "idle" }), ts: 5 },
  ]);
  assert.equal(state.tokens, 300);
  assert.equal(state.beforeTokens, 1_000);
  assert.equal(state.contextWindow, 1_000);
  assert.equal(state.busy, false);
  assert.equal(state.action, "compaction");
  assert.deepEqual(state.last, last);
});

test("readContextState clears a stale busy flag after an interrupted run", () => {
  const state = readContextState([
    {
      seq: 1,
      type: "context",
      data: JSON.stringify({
        action: "compacting",
        method: "compaction",
        beforeTokens: 1_000,
        afterTokens: 1_000,
        removedMessages: 2,
        threshold: 90,
      }),
      ts: 1,
    },
    { seq: 2, type: "status", data: JSON.stringify({ status: "interrupted" }), ts: 2 },
  ]);
  assert.equal(state.busy, false);
});

test("manageContext falls back to the model context window", async () => {
  const messages = [user("old"), big("old answer"), user("latest")];
  const result = await manageContext({
    ...contextInput(messages),
    contextWindow: null,
    model: { id: "test-model", contextWindow: 1_000 },
    settings: {
      ...DEFAULT_CONTEXT_SETTINGS,
      method: "sliding",
      slidingThreshold: 90,
      slidingRemovePercent: 30,
    },
  });
  assert.equal(result.changed, true);
  assert.equal(result.method, "sliding");
});

