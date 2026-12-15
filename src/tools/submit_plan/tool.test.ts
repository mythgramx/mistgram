import { test } from "node:test";
import assert from "node:assert/strict";
import { submitPlanTool } from "./tool.ts";
import { respondToUserInput } from "../../interaction/index.ts";

const PLAN = "1. Read the codebase\n2. Implement the tools\n3. Verify with tests";

function ctx(sessionId = "plansession") {
  let requestId = "";
  let emitted: any = null;
  return {
    ctx: {
      workspace: "/tmp",
      sessionId,
      signal: new AbortController().signal,
      model: {},
      emit: (event: any) => {
        emitted = event;
        if (event.type === "user_input_request") requestId = event.requestId;
      },
    },
    requestId: () => requestId,
    emitted: () => emitted,
  };
}

const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

test("submit_plan emits a plan request and reports approval", async () => {
  const harness = ctx();
  const pending = submitPlanTool.execute({ plan: PLAN }, harness.ctx);
  await wait();

  const request = harness.emitted();
  assert.equal(request.type, "user_input_request");
  assert.equal(request.kind, "plan");
  assert.equal(request.plan, PLAN);

  respondToUserInput("plansession", harness.requestId(), {
    status: "submitted",
    values: [{ index: 0, request: "plan", value: PLAN }],
  });
  const res: any = await pending;
  assert.equal(res.isError, undefined, res.output);
  assert.match(res.output, /status=approved/);
  assert.match(res.output, /Implement the tools/);
});

test("submit_plan returns the edited plan when the user changes it", async () => {
  const harness = ctx("plansession-edit");
  const pending = submitPlanTool.execute({ plan: PLAN }, harness.ctx);
  await wait();

  const edited = "1. Read the codebase\n2. Implement only embed_url\n3. Verify";
  respondToUserInput("plansession-edit", harness.requestId(), {
    status: "submitted",
    values: [{ index: 0, request: "plan", value: edited }],
  });
  const res: any = await pending;
  assert.equal(res.isError, undefined, res.output);
  assert.match(res.output, /status=edited/);
  assert.match(res.output, /Implement only embed_url/);
});

test("submit_plan reports a cancelled review", async () => {
  const harness = ctx("plansession-cancel");
  const pending = submitPlanTool.execute({ plan: PLAN }, harness.ctx);
  await wait();

  respondToUserInput("plansession-cancel", harness.requestId(), { status: "rejected" });
  const res: any = await pending;
  assert.match(res.output, /status=cancelled/);
  assert.match(res.output, /Do not start implementing/);
});

test("submit_plan times out when the user does not respond", async () => {
  const previous = process.env.MYTHGRAM_INPUT_TIMEOUT_MS;
  process.env.MYTHGRAM_INPUT_TIMEOUT_MS = "40";
  try {
    const harness = ctx("plansession-timeout");
    const res: any = await submitPlanTool.execute({ plan: PLAN }, harness.ctx);
    assert.match(res.output, /status=timeout/);
    assert.match(res.output, /3 minutes/);
  } finally {
    if (previous === undefined) delete process.env.MYTHGRAM_INPUT_TIMEOUT_MS;
    else process.env.MYTHGRAM_INPUT_TIMEOUT_MS = previous;
  }
});
