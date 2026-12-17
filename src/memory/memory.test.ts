import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-memory-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir, datadir } = await import("../datadir/index.ts");
ensureDatadir();
const { db } = await import("../db/index.ts");
await db.init();
const { repo } = await import("../db/repo.ts");
const {
  BUILTIN_MEMORY_FILES,
  buildMemoryContext,
  createMemory,
  deleteMemory,
  ensureMemoryStore,
  listMemories,
  readMemory,
  searchMemory,
  updateMemory,
} = await import("./index.ts");

after(async () => {
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("the store creates the four built-in files and an absolute-path registry", async () => {
  const files = await ensureMemoryStore();
  assert.equal(files.length, BUILTIN_MEMORY_FILES.length);
  for (const builtin of BUILTIN_MEMORY_FILES) {
    const record = files.find((file) => file.filename === builtin.filename);
    assert.ok(record, `${builtin.filename} is missing`);
    assert.equal(record.builtin, true);
    assert.equal(record.sendWithFirstRequest, true);
    assert.ok(record.description.length > 10);
    assert.ok(record.file.startsWith(datadir.memory));
    assert.equal((await stat(record.file)).isFile(), true);
  }

  const registry = JSON.parse(await readFile(datadir.memoryFile, "utf8"));
  assert.equal(registry.files.length, BUILTIN_MEMORY_FILES.length);
  for (const entry of registry.files) assert.ok(entry.file.startsWith("/"));
});

test("a custom memory file is written, registered and cannot be duplicated", async () => {
  const memory = await createMemory({
    filename: "PROJECT-NOTES",
    description: "Facts about the billing service.",
    content: "# Billing\n\nThe billing service uses Postgres 16.\n",
  });
  assert.equal(memory.filename, "PROJECT-NOTES.md");
  assert.equal(memory.builtin, false);
  assert.equal(memory.sendWithFirstRequest, true);
  assert.equal(await readFile(memory.file, "utf8"), "# Billing\n\nThe billing service uses Postgres 16.\n");

  await assert.rejects(
    () => createMemory({ filename: "project-notes.md", description: "Duplicate", content: "x" }),
    /already exists/i,
  );
  await assert.rejects(
    () => createMemory({ filename: "notes.txt", description: "Wrong extension", content: "x" }),
    /Markdown/i,
  );
  await assert.rejects(() => createMemory({ filename: "x.md", description: "", content: "x" }), /Description/);
});

test("updating a file rewrites its content and the first-request flag", async () => {
  const [memory] = (await listMemories()).filter((file) => file.filename === "PROJECT-NOTES.md");
  const updated = await updateMemory(memory.id, {
    content: "# Billing\n\nNow on Postgres 17.\n",
    sendWithFirstRequest: false,
    description: "Billing service facts.",
  });
  assert.equal(updated.sendWithFirstRequest, false);
  assert.equal(updated.description, "Billing service facts.");
  const detail = await readMemory(memory.id);
  assert.match(detail.content, /Postgres 17/);
});

test("memory context includes flagged files only and honours the master switch", async () => {
  const context = await buildMemoryContext();
  assert.match(context, /MEMORY\.md/);
  assert.match(context, /USER\.md/);
  assert.doesNotMatch(context, /PROJECT-NOTES\.md/, "a file with sendWithFirstRequest=false must be skipped");

  await repo.setSetting("memory_enabled", false);
  assert.equal(await buildMemoryContext(), "");
  await repo.setSetting("memory_enabled", true);
});

test("files the agent writes are adopted with a description from their first heading", async () => {
  const path = join(datadir.memory, "ENVIRONMENT.md");
  await writeFile(path, "# Environment\n\nNode 24, pnpm, Postgres 17 on port 5432.\n", "utf8");
  const files = await listMemories();
  const adopted = files.find((file) => file.filename === "ENVIRONMENT.md");
  assert.ok(adopted, "the unregistered file should be adopted");
  assert.equal(adopted.description, "Environment");
  assert.equal(adopted.builtin, false);

  // The registry now knows about it, and search sees it.
  const registry = JSON.parse(await readFile(datadir.memoryFile, "utf8"));
  assert.ok(registry.files.some((entry: { filename: string }) => entry.filename === "ENVIRONMENT.md"));
});

test("a deleted built-in file is recreated on the next read", async () => {
  const record = (await listMemories()).find((file) => file.filename === "TEMP-MEMORY.md")!;
  await rm(record.file, { force: true });
  const files = await listMemories();
  assert.ok(files.some((file) => file.filename === "TEMP-MEMORY.md"));
});

test("built-in files cannot be deleted, custom files can", async () => {
  const builtin = (await listMemories()).find((file) => file.builtin)!;
  await assert.rejects(() => deleteMemory(builtin.id), /cannot be deleted/i);

  const custom = await createMemory({ filename: "SCRATCH.md", description: "Throwaway notes.", content: "tmp" });
  await deleteMemory(custom.id);
  const files = await listMemories();
  assert.equal(files.some((file) => file.id === custom.id), false);
  assert.equal(await stat(custom.file).catch(() => null), null);
});

test("search returns matching lines with paths and line numbers", async () => {
  const { hits, files } = await searchMemory("Postgres");
  assert.ok(files >= 5);
  assert.ok(hits.length >= 2, "both Postgres lines should match");
  for (const hit of hits) {
    assert.ok(hit.file.startsWith("/"));
    assert.ok(hit.line >= 1);
    assert.match(hit.text.toLowerCase(), /postgres/);
  }
  assert.equal((await searchMemory("zzz-does-not-exist")).hits.length, 0);
});

test("search caps results at 100 lines", async () => {
  const lines = Array.from({ length: 250 }, (_, index) => `- needle entry ${index + 1}`).join("\n");
  await createMemory({ filename: "BULK.md", description: "Many matching lines.", content: lines });
  const { hits } = await searchMemory("needle");
  assert.equal(hits.length, 100);
});
