import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-subagent-list-"));
process.env.MISTGRAM_ROOT = root;

const { listSubAgentsTool } = await import("./tool.ts");
const { createSubAgent } = await import("../../subagents/store.ts");

test("list_sub_agents reports an empty store", async () => {
  const res: any = await listSubAgentsTool.execute({}, { workspace: root, sessionId: "s", signal: new AbortController().signal, model: {} });
  assert.notEqual(res.isError, true);
  assert.match(res.output, /No sub-agents/);
});

test("list_sub_agents returns names, descriptions and tool counts", async () => {
  await createSubAgent({
    name: "writer",
    description: "Writes documentation.",
    systemPrompt: "You write docs.",
    tools: ["file_read", "file_write"],
  });
  const res: any = await listSubAgentsTool.execute({}, { workspace: root, sessionId: "s", signal: new AbortController().signal, model: {} });
  assert.notEqual(res.isError, true);
  assert.match(res.output, /writer/);
  assert.match(res.output, /Writes documentation/);
  assert.match(res.output, /file_read/);
  await rm(root, { recursive: true, force: true });
});
