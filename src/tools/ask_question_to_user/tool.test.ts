import { test } from "node:test";
import assert from "node:assert/strict";
import { sleep } from "../../util/async.ts";
import { askQuestionToUserTool } from "./tool.ts";
import { respondToUserInput } from "../../interaction/index.ts";

const sessionId = "askquestion1234567890";

function context(events: any[]) {
  return {
    workspace: process.cwd(),
    sessionId,
    signal: new AbortController().signal,
    model: {},
    toolCallId: "call_questions",
    emit: (event: any) => events.push(event),
  };
}

async function waitForRequest(events: any[]): Promise<any> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const event = events.find((value) => value.type === "user_input_request");
    if (event) return event;
    await sleep(5);
  }
  throw new Error("user_input_request was not emitted");
}

test("ask_question_to_user returns selected and custom answers", async () => {
  const events: any[] = [];
  const pending = askQuestionToUserTool.execute(
    {
      questions: [
        { question: "Which database?", context: "It changes the setup.", options: ["SQLite", "Postgres"] },
        { question: "Deploy target?", context: "Where should it run?", options: ["Local", "Cloud"] },
      ],
    },
    context(events),
  );
  const request = await waitForRequest(events);
  assert.equal(request.kind, "questions");
  assert.equal(request.questions.length, 2);

  respondToUserInput(sessionId, request.requestId, {
    status: "submitted",
    answers: [
      { index: 0, question: "Which database?", answer: "SQLite" },
      { index: 1, question: "Deploy target?", answer: "My own server" },
    ],
  });
  const result: any = await pending;
  assert.equal(result.isError, undefined);
  assert.match(result.output, /Which database\?: SQLite/);
  assert.match(result.output, /Deploy target\?: My own server/);
});

test("ask_question_to_user supports skipping every question", async () => {
  const events: any[] = [];
  const pending = askQuestionToUserTool.execute(
    {
      questions: [
        { question: "Continue?", context: "Needs a decision.", options: ["Yes", "No"] },
      ],
    },
    context(events),
  );
  const request = await waitForRequest(events);
  respondToUserInput(sessionId, request.requestId, { status: "skipped" });
  const result: any = await pending;
  assert.match(result.output, /status=skipped/);
  assert.ok(events.some((event) => event.type === "user_input_response" && event.status === "skipped"));
});
