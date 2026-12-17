import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-knowledge-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir, datadir } = await import("../datadir/index.ts");
ensureDatadir();
const { db } = await import("../db/index.ts");
await db.init();
const {
  createKnowledge,
  deleteKnowledge,
  ensureKnowledgeStore,
  getKnowledgeStoreView,
  listKnowledge,
  readKnowledgeFile,
  searchKnowledge,
  updateKnowledge,
} = await import("./index.ts");

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/page") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><title>Deployment guide</title>
      <meta name="description" content="How the service is deployed"></head>
      <body><main><h1>Deployment guide</h1>
      <p>Deploy with <code>make release</code>. Roll back with <code>make rollback</code>.</p>
      <h2>Health checks</h2><p>Check <strong>/healthz</strong> after every deploy.</p>
      </main></body></html>`);
    return;
  }
  if (url.pathname === "/data.txt") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("region=eu-west-1\ncluster=prod-blue\n");
    return;
  }
  res.writeHead(404).end("not found");
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
const port = typeof address === "object" && address ? address.port : 0;
const base = `http://127.0.0.1:${port}`;
const curlAvailable = spawnSync("curl", ["--version"], { stdio: "ignore" }).status === 0;

// Workspace sources for the upload method.
const uploads = join(root, "sources");
await mkdir(join(uploads, "policies"), { recursive: true });
const singleFile = join(uploads, "architecture.md");
await writeFile(singleFile, "# Architecture\n\nThe API talks to Postgres through a pool.\n", "utf8");
await writeFile(join(uploads, "policies", "on-call.md"), "# On-call\n\nPage the platform team for database incidents.\n", "utf8");

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("the store creates the knowledge directory and registry", async () => {
  await ensureKnowledgeStore();
  assert.equal((await stat(datadir.knowledge)).isDirectory(), true);
  const view = await getKnowledgeStoreView();
  assert.equal(view.count, 0);
  assert.ok(view.registryFile.startsWith(datadir.knowledge));
});

test("all four sources can be added at once under one knowledge entry", async () => {
  const items = [
    { kind: "upload" as const, path: singleFile },
    { kind: "upload" as const, path: join(uploads, "policies") },
    { kind: "docs" as const, url: `${base}/page` },
    { kind: "text" as const, name: "runbook", content: "Rotate the API key every 90 days." },
    ...(curlAvailable ? [{ kind: "curl" as const, command: `curl -s ${base}/data.txt` }] : []),
  ];

  const record = await createKnowledge({ name: "Deploy Runbook", useWhen: "Deploying or rolling back the API.", items });

  assert.equal(record.name, "Deploy Runbook");
  assert.equal(record.slug, "deploy-runbook");
  assert.equal(record.dir, join(datadir.knowledge, "deploy-runbook"));
  assert.equal(record.filesDir, join(record.dir, "files"));
  assert.equal(record.files.length, items.length);
  for (const file of record.files) {
    assert.ok(file.file.startsWith(record.filesDir));
    assert.ok(file.size > 0);
  }

  const names = record.files.map((file) => file.name);
  assert.ok(names.includes("files/architecture.md"));
  assert.ok(names.includes("files/policies/on-call.md"));
  assert.ok(names.some((name) => name.endsWith(".md") && name.includes("127.0.0.1")));
  assert.ok(names.includes("files/runbook.md"));
  if (curlAvailable) assert.ok(names.some((name) => name.startsWith("files/curl-")));

  const registry = JSON.parse(await readFile(datadir.knowledgeFile, "utf8"));
  assert.equal(registry.knowledge.length, 1);
  assert.equal(registry.knowledge[0].useWhen, "Deploying or rolling back the API.");
  assert.ok(registry.knowledge[0].files.every((file: { file: string }) => file.file.startsWith("/")));

  const guide = await readFile(join(record.dir, "KNOWLEDGE.md"), "utf8");
  assert.match(guide, /name: "Deploy Runbook"/);
  assert.match(guide, /use_when: "Deploying or rolling back the API\."/);
  assert.match(guide, /files\/architecture\.md/);

  // The scraped page kept its readable content.
  const docs = record.files.find((file) => file.name.includes("127.0.0.1"))!;
  assert.match(await readFile(docs.file, "utf8"), /make rollback/);
});

test("knowledge names are unique, case-insensitively", async () => {
  await assert.rejects(
    () => createKnowledge({ name: "deploy runbook", useWhen: "x", items: [{ kind: "text", content: "x" }] }),
    /already exists/i,
  );
  await assert.rejects(() => createKnowledge({ name: "No files", useWhen: "x", items: [] }), /at least one/i);
  // A failed create leaves no folder behind.
  assert.equal(await stat(join(datadir.knowledge, "no-files")).catch(() => null), null);
});

test("renaming moves the folder and updates the guide", async () => {
  const [record] = await listKnowledge();
  const renamed = await updateKnowledge(record.id, { name: "Release Runbook", useWhen: "Releasing the API." });
  assert.equal(renamed.slug, "release-runbook");
  assert.equal((await stat(join(datadir.knowledge, "release-runbook"))).isDirectory(), true);
  assert.equal(await stat(join(datadir.knowledge, "deploy-runbook")).catch(() => null), null);
  assert.match(await readFile(join(renamed.dir, "KNOWLEDGE.md"), "utf8"), /use_when: "Releasing the API\."/);
});

test("one stored file can be read, but paths outside the entry are refused", async () => {
  const [record] = await listKnowledge();
  const file = record.files[0];
  const detail = await readKnowledgeFile(record.id, file.file);
  assert.equal(detail.file, file.file);
  assert.ok(detail.content.length > 0);
  await assert.rejects(() => readKnowledgeFile(record.id, "/etc/passwd"), /not part of this knowledge/i);
});

test("search covers every entry and its guide file", async () => {
  const { hits, files } = await searchKnowledge("rollback");
  assert.ok(files >= 2);
  assert.ok(hits.some((hit) => hit.file.includes("127.0.0.1")));
  const guides = await searchKnowledge("Releasing the API");
  assert.ok(guides.hits.some((hit) => hit.file.endsWith("KNOWLEDGE.md")));
  assert.equal((await searchKnowledge("zzz-not-here")).hits.length, 0);
});

test("a knowledge folder the agent creates is adopted with its frontmatter", async () => {
  // The agent can build a folder by hand: `files/` plus a guide with frontmatter.
  const dir = join(datadir.knowledge, "incident-notes");
  await mkdir(join(dir, "files"), { recursive: true });
  await writeFile(join(dir, "files", "postmortem.md"), "Root cause: connection pool exhaustion.\n", "utf8");
  await writeFile(
    join(dir, "KNOWLEDGE.md"),
    `---\nname: "Incident Notes"\nuse_when: "Investigating production incidents."\n---\n\n# Incident Notes\n`,
    "utf8",
  );
  const records = await listKnowledge();
  const adopted = records.find((record) => record.slug === "incident-notes");
  assert.ok(adopted, "the unregistered folder should be adopted");
  assert.equal(adopted.name, "Incident Notes");
  assert.equal(adopted.useWhen, "Investigating production incidents.");
  assert.equal(adopted.files.length, 1);

  const registry = JSON.parse(await readFile(datadir.knowledgeFile, "utf8"));
  assert.ok(registry.knowledge.some((entry: { slug: string }) => entry.slug === "incident-notes"));
});

test("deleting an entry removes its folder", async () => {
  const records = await listKnowledge();
  const target = records.find((record) => record.slug === "incident-notes")!;
  await deleteKnowledge(target.id);
  assert.equal(await stat(target.dir).catch(() => null), null);
  assert.equal((await listKnowledge()).some((record) => record.id === target.id), false);
});
