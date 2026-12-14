import { test } from "node:test";
import assert from "node:assert/strict";
import { sleep } from "../../util/async.ts";
import { askForSomethingTool } from "./tool.ts";
import { respondToUserInput } from "../../interaction/index.ts";

const sessionId = "askform1234567890";

function context(events: any[]) {
  return {
    workspace: process.cwd(),
    sessionId,
    signal: new AbortController().signal,
    model: {},
    toolCallId: "call_form",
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

test("ask_for_something waits for values and returns them to the model", async () => {
  const events: any[] = [];
  const pending = askForSomethingTool.execute(
    { items: [{ request: "Project name", placeholder: "my-project" }] },
    context(events),
  );
  const request = await waitForRequest(events);
  assert.equal(request.kind, "form");
  assert.equal(request.items.length, 1);

  const responded = respondToUserInput(sessionId, request.requestId, {
    status: "submitted",
    values: [{ index: 0, request: "Project name", value: "my-project" }],
  });
  assert.equal(responded, true);

  const result: any = await pending;
  assert.equal(result.isError, undefined);
  assert.match(result.output, /status=submitted/);
  assert.match(result.output, /Project name: my-project/);
  assert.ok(events.some((event) => event.type === "user_input_response" && event.status === "submitted"));
});

test("ask_for_something supports rejecting individual fields and the whole request", async () => {
  const events: any[] = [];
  const pending = askForSomethingTool.execute(
    {
      items: [
        { request: "Name", placeholder: "name" },
        { request: "Email", placeholder: "you@example.com" },
      ],
    },
    context(events),
  );
  const request = await waitForRequest(events);
  respondToUserInput(sessionId, request.requestId, {
    status: "submitted",
    values: [
      { index: 0, request: "Name", value: "Ada" },
      { index: 1, request: "Email", value: "", rejected: true },
    ],
  });
  const result: any = await pending;
  assert.match(result.output, /Name: Ada/);
  assert.match(result.output, /Email: \[rejected by the user\]/);

  const rejectedEvents: any[] = [];
  const rejected = askForSomethingTool.execute(
    { items: [{ request: "Anything", placeholder: "value" }] },
    context(rejectedEvents),
  );
  const next = await waitForRequest(rejectedEvents);
  respondToUserInput(sessionId, next.requestId, { status: "rejected" });
  const rejectedResult: any = await rejected;
  assert.match(rejectedResult.output, /status=rejected/);
});

test("ask_for_something times out after the configured wait", async () => {
  process.env.MYTHGRAM_INPUT_TIMEOUT_MS = "30";
  try {
    const events: any[] = [];
    const result: any = await askForSomethingTool.execute(
      { items: [{ request: "Slow", placeholder: "value" }] },
      context(events),
    );
    assert.match(result.output, /status=timeout/);
    assert.ok(events.some((event) => event.type === "user_input_response" && event.status === "timeout"));
  } finally {
    delete process.env.MYTHGRAM_INPUT_TIMEOUT_MS;
  }
});
