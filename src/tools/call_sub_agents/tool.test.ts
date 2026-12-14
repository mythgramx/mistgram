import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-subagent-call-"));
process.env.MISTGRAM_ROOT = root;

const { callSubAgentsTool } = await import("./tool.ts");
const { createSubAgent } = await import("../../subagents/store.ts");
const { createSubAgentRuntime } = await import("../../subagents/runtime.ts");

const baseCtx = () => ({ workspace: root, sessionId: "s", signal: new AbortController().signal, model: {} });

test("call_sub_agents fails when the runtime is unavailable", async () => {
  const res: any = await callSubAgentsTool.execute(
    { agents: [{ agent: "writer", task: "Write a line.", send_my_context: false }], wait_for_output: true },
    baseCtx(),
  );
  assert.equal(res.isError, true);
  assert.match(res.output, /not available/i);
});

test("call_sub_agents rejects unknown sub-agents before starting a run", async () => {
  const runtime = createSubAgentRuntime({
    workspace: root,
    sessionId: "s",
    provider: { id: "test", name: "Test", baseUrl: "http://localhost:1" },
    model: { id: "test-model", vision: false },
    getSignal: () => new AbortController().signal,
    getConversation: () => [],
  });
  const res: any = await callSubAgentsTool.execute(
    { agents: [{ agent: "missing", task: "Do work.", send_my_context: false }], wait_for_output: true },
    { ...baseCtx(), subAgents: runtime },
  );
  assert.equal(res.isError, true);
  assert.match(res.output, /was not found/i);
  await rm(root, { recursive: true, force: true });
});

test("call_sub_agents formats background run metadata for the main agent", async () => {
  await createSubAgent({ name: "writer", description: "Writes.", systemPrompt: "You write.", tools: ["file_read"] });
  const ctx = {
    ...baseCtx(),
    subAgents: {
      call: async () => [
        {
          runId: "run_abc123",
          agent: "writer",
          status: "started" as const,
          output: "",
          outputPath: "/tmp/out/run_abc123.md",
        },
      ],
    },
  };
  const res: any = await callSubAgentsTool.execute(
    { agents: [{ agent: "writer", task: "Write a line.", send_my_context: true }], wait_for_output: false },
    ctx,
  );
  assert.notEqual(res.isError, true);
  assert.match(res.output, /agent=writer run_id=run_abc123 status=started/);
  assert.match(res.output, /output=\/tmp\/out\/run_abc123\.md/);
  await rm(root, { recursive: true, force: true });
});
