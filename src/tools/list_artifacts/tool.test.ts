import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

let root = "";
let listArtifactsTool: typeof import("./tool.ts").listArtifactsTool;
let saveArtifactFromPath: typeof import("../../artifacts/index.ts").saveArtifactFromPath;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "mist-list-artifacts-"));
  process.env.MISTGRAM_ROOT = root;
  ({ listArtifactsTool } = await import("./tool.ts"));
  ({ saveArtifactFromPath } = await import("../../artifacts/index.ts"));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("list_artifacts reports an empty store", async () => {
  const result: any = await listArtifactsTool.execute({}, ctx(root));
  assert.equal(result.isError, undefined);
  assert.match(result.output, /No artifacts saved yet/);
});

test("list_artifacts returns metadata for every saved artifact", async () => {
  const markdown = join(root, "notes.md");
  await writeFile(markdown, "# Notes\n", "utf8");
  const markdownRecord = await saveArtifactFromPath({
    filePath: markdown,
    title: "Notes",
    description: "Markdown notes.",
    type: "markdown",
  });

  const data = join(root, "data.json");
  await writeFile(data, '{"ok":true}', "utf8");
  const dataRecord = await saveArtifactFromPath({
    filePath: data,
    title: "Data",
    description: "JSON payload.",
    type: "json",
  });

  const result: any = await listArtifactsTool.execute({}, ctx(root));
  assert.equal(result.isError, undefined);
  assert.match(result.output, /2 artifacts:/);
  for (const record of [markdownRecord, dataRecord]) {
    assert.match(result.output, new RegExp(`artifact_id: ${record.id}`));
    assert.match(result.output, new RegExp(`title: ${record.title}`));
    assert.match(result.output, new RegExp(`type: ${record.type}`));
    assert.ok(result.output.includes(record.file), result.output);
  }
});
