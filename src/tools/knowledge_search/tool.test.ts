import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-knowledge-search-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../../datadir/index.ts");
ensureDatadir();
const { db } = await import("../../db/index.ts");
await db.init();
const { createKnowledge, ensureKnowledgeStore } = await import("../../knowledge/index.ts");
const { knowledgeSearchTool } = await import("./tool.ts");

const ctx = () => ({
  workspace: root,
  sessionId: "knowledgesearchsession",
  signal: new AbortController().signal,
  model: {},
});

after(async () => {
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("knowledge_search returns stored file paths and matching lines", async () => {
  await ensureKnowledgeStore();
  const record = await createKnowledge({
    name: "API Style",
    useWhen: "Writing or reviewing HTTP handlers.",
    items: [{ kind: "text", name: "style", content: "Handlers return RFC 9457 problem details.\n" }],
  });

  const result: any = await knowledgeSearchTool.execute({ query: "problem details" }, ctx());
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /problem details/);
  assert.ok(record.files.some((file) => result.output.includes(file.file)));
  assert.match(result.output, /file_read/);
});

test("knowledge_search searches the guide file as well", async () => {
  const result: any = await knowledgeSearchTool.execute({ query: "reviewing HTTP handlers" }, ctx());
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /KNOWLEDGE\.md/);
});

test("knowledge_search reports a miss without failing", async () => {
  const result: any = await knowledgeSearchTool.execute({ query: "graphql federation" }, ctx());
  assert.equal(result.isError, undefined);
  assert.match(result.output, /no matches/i);
});

test("knowledge_search returns at most 100 lines", async () => {
  const lines = Array.from({ length: 160 }, (_, index) => `- retry rule ${index + 1}`).join("\n");
  await createKnowledge({
    name: "Retry Policy",
    useWhen: "Adding retries.",
    items: [{ kind: "text", name: "retries", content: lines }],
  });
  const result: any = await knowledgeSearchTool.execute({ query: "retry rule" }, ctx());
  const matches = result.output.split("\n").filter((line: string) => /:\d+: /.test(line));
  assert.equal(matches.length, 100);
});
