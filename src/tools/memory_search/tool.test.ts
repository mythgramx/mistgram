import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-memory-search-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
ensureDatadir();
const { db } = await import("../../db/index.ts");
await db.init();
const { repo } = await import("../../db/repo.ts");
const { createMemory, ensureMemoryStore } = await import("../../memory/index.ts");
const { memorySearchTool } = await import("./tool.ts");

const ctx = () => ({
  workspace: root,
  sessionId: "memorysearchsession",
  signal: new AbortController().signal,
  model: {},
});

after(async () => {
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("memory_search returns file paths and matching lines", async () => {
  await ensureMemoryStore();
  const memory = await createMemory({
    filename: "SERVICES.md",
    description: "Service inventory.",
    content: "# Services\n\nThe ingest worker listens on port 7070.\n",
  });

  const result: any = await memorySearchTool.execute({ query: "ingest worker port" }, ctx());
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, new RegExp(`${memory.file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:3`));
  assert.match(result.output, /7070/);
  assert.match(result.output, /file_read/);
});

test("memory_search reports a miss without failing", async () => {
  const result: any = await memorySearchTool.execute({ query: "kubernetes operator" }, ctx());
  assert.equal(result.isError, undefined);
  assert.match(result.output, /no matches/i);
});

test("memory_search refuses to run when memory is turned off", async () => {
  await repo.setSetting("memory_enabled", false);
  const result: any = await memorySearchTool.execute({ query: "ingest" }, ctx());
  assert.equal(result.isError, true);
  assert.match(result.output, /Settings → Memory/);
  await repo.setSetting("memory_enabled", true);
});

test("memory_search requires a query", async () => {
  const result: any = await memorySearchTool.execute({ query: "   " }, ctx());
  assert.equal(result.isError, true);
  assert.match(result.output, /query is required/);
});

test("memory_search returns at most 100 lines", async () => {
  const lines = Array.from({ length: 180 }, (_, index) => `- needle ${index + 1}`).join("\n");
  await createMemory({ filename: "MANY.md", description: "Many matches.", content: lines });
  const result: any = await memorySearchTool.execute({ query: "needle" }, ctx());
  const matches = result.output.split("\n").filter((line: string) => /:\d+: /.test(line));
  assert.equal(matches.length, 100);
});
