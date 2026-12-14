import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-custom-agents-"));
process.env.MISTGRAM_ROOT = root;

const {
  createCustomAgent,
  customAgentsDir,
  customAgentsRegistryFile,
  defaultCustomAgentTools,
  deleteCustomAgent,
  ensureCustomAgentStore,
  getCustomAgent,
  listCustomAgents,
  readCustomAgentPrompt,
  updateCustomAgent,
} = await import("./store.ts");

test("creates a custom agent with prompt file and registry entry", async () => {
  await ensureCustomAgentStore();
  const agent = await createCustomAgent({
    name: "code-reviewer",
    description: "Reviews code changes",
    systemPrompt: "You review code.",
    tools: ["file_read", "grep"],
  });

  assert.equal(agent.name, "code-reviewer");
  assert.equal(agent.systemPromptFile, join(customAgentsDir(), "code-reviewer", "system-prompt.md"));
  assert.match(await readFile(agent.systemPromptFile, "utf8"), /You review code\./);

  const registry = JSON.parse(await readFile(customAgentsRegistryFile(), "utf8"));
  assert.equal(registry.customAgents.length, 1);
  assert.equal(registry.customAgents[0].name, "code-reviewer");
  assert.deepEqual(registry.customAgents[0].tools, ["file_read", "grep"]);
});

test("defaults to every tool, including agent-management tools", async () => {
  const agent = await createCustomAgent({
    name: "full-agent",
    description: "Full access",
    systemPrompt: "Do everything.",
  });
  const tools = defaultCustomAgentTools();
  assert.deepEqual(agent.tools, tools);
  for (const required of ["create_sub_agent", "call_sub_agents", "list_sub_agents", "show_artifact_to_user", "present_design", "present_slides"]) {
    assert.ok(agent.tools.includes(required), `missing ${required}`);
  }
});

test("updates prompt, tools and name", async () => {
  const updated = await updateCustomAgent("full-agent", {
    newName: "full-agent-renamed",
    description: "Renamed agent",
    systemPrompt: "New instructions.",
    tools: ["file_write"],
  });

  assert.equal(updated.name, "full-agent-renamed");
  assert.deepEqual(updated.tools, ["file_write"]);
  assert.equal(await readCustomAgentPrompt("full-agent-renamed"), "New instructions.\n");
  await assert.rejects(stat(join(customAgentsDir(), "full-agent")), /ENOENT/);
  assert.ok((await getCustomAgent("full-agent-renamed")).directory.endsWith("full-agent-renamed"));
});

test("rejects invalid and duplicate names", async () => {
  await assert.rejects(
    createCustomAgent({ name: "Bad Name", description: "x", systemPrompt: "y" }),
    /lowercase letters/,
  );
  await assert.rejects(
    createCustomAgent({ name: "code-reviewer", description: "x", systemPrompt: "y" }),
    /already exists/,
  );
});

test("lists and deletes custom agents", async () => {
  const names = (await listCustomAgents()).map((agent) => agent.name);
  assert.deepEqual(names, ["code-reviewer", "full-agent-renamed"]);

  await deleteCustomAgent("full-agent-renamed");
  assert.deepEqual((await listCustomAgents()).map((agent) => agent.name), ["code-reviewer"]);
  await assert.rejects(stat(join(customAgentsDir(), "full-agent-renamed")), /ENOENT/);
  await rm(root, { recursive: true, force: true });
});
