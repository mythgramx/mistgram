import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-subagent-create-"));
process.env.MISTGRAM_ROOT = root;

const { createSubAgentTool } = await import("./tool.ts");
const { readSubAgentPrompt, listSubAgents } = await import("../../subagents/store.ts");
const { datadir } = await import("../../datadir/index.ts");

test("create_sub_agent writes system-prompt.md and registers the agent", async () => {
  const res: any = await createSubAgentTool.execute(
    { name: "web-researcher", description: "Research topics on the web.", system_prompt: "You research carefully." },
    { workspace: root, sessionId: "s", signal: new AbortController().signal, model: {} },
  );
  assert.notEqual(res.isError, true);
  assert.match(res.output, /web-researcher/);

  const agents = await listSubAgents();
  assert.equal(agents.length, 1);
  assert.equal(agents[0].name, "web-researcher");
  assert.equal(agents[0].systemPromptPath, join(datadir.subAgents, "web-researcher", "system-prompt.md"));
  assert.equal(await readFile(agents[0].systemPromptPath, "utf8"), "You research carefully.\n");
  assert.equal(await readSubAgentPrompt("web-researcher"), "You research carefully.\n");
  assert.ok(agents[0].tools.includes("file_read"));
  assert.ok(!agents[0].tools.includes("create_sub_agent"));
  assert.ok(!agents[0].tools.includes("call_sub_agents"));
});

test("create_sub_agent rejects a duplicate name", async () => {
  const res: any = await createSubAgentTool.execute(
    { name: "web-researcher", description: "Duplicate.", system_prompt: "x" },
    { workspace: root, sessionId: "s", signal: new AbortController().signal, model: {} },
  );
  assert.equal(res.isError, true);
  assert.match(res.output, /already exists/i);
});

test("create_sub_agent rejects invalid names", async () => {
  const res: any = await createSubAgentTool.execute(
    { name: "Bad Name", description: "Invalid.", system_prompt: "x" },
    { workspace: root, sessionId: "s", signal: new AbortController().signal, model: {} },
  );
  assert.equal(res.isError, true);
  await rm(root, { recursive: true, force: true });
});
