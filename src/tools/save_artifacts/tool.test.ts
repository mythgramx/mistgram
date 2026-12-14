import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

let root = "";
let saveArtifactsTool: typeof import("./tool.ts").saveArtifactsTool;
let listArtifactsTool: typeof import("../list_artifacts/tool.ts").listArtifactsTool;
let showArtifactToUserTool: typeof import("../show_artifact_to_user/tool.ts").showArtifactToUserTool;
let getArtifactsStatus: typeof import("../../artifacts/index.ts").getArtifactsStatus;
let updateArtifact: typeof import("../../artifacts/index.ts").updateArtifact;
let deleteArtifact: typeof import("../../artifacts/index.ts").deleteArtifact;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "mist-artifacts-"));
  process.env.MISTGRAM_ROOT = root;
  ({ saveArtifactsTool } = await import("./tool.ts"));
  ({ listArtifactsTool } = await import("../list_artifacts/tool.ts"));
  ({ showArtifactToUserTool } = await import("../show_artifact_to_user/tool.ts"));
  ({ getArtifactsStatus, updateArtifact, deleteArtifact } = await import("../../artifacts/index.ts"));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("save_artifacts copies the file into .mistgram/artifacts/<id>/ and registers it", async () => {
  const source = join(root, "report.md");
  await writeFile(source, "# Report\n\nHello artifacts.\n", "utf8");

  const result: any = await saveArtifactsTool.execute(
    {
      artifact_file_path: source,
      title: "Quarterly report",
      description: "A markdown report used in tests.",
      type: "markdown",
    },
    ctx(root),
  );

  assert.equal(result.isError, undefined);
  const id = /artifact_id=([a-z0-9]+)/.exec(result.output)?.[1];
  assert.ok(id, result.output);

  const stored = await readFile(join(root, ".mistgram", "artifacts", id!, "report.md"), "utf8");
  assert.match(stored, /Hello artifacts/);

  const registry = JSON.parse(await readFile(join(root, ".mistgram", "artifacts", "artifacts.json"), "utf8"));
  assert.equal(registry.artifacts.length, 1);
  assert.equal(registry.artifacts[0].id, id);
  assert.equal(registry.artifacts[0].type, "markdown");
  assert.equal(registry.artifacts[0].title, "Quarterly report");
});

test("save_artifacts rejects media files", async () => {
  const image = join(root, "photo.png");
  await writeFile(image, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const result: any = await saveArtifactsTool.execute(
    { artifact_file_path: image, title: "Photo", description: "Should fail.", type: "text" },
    ctx(root),
  );
  assert.equal(result.isError, true);
  assert.match(result.output, /Images, video and audio/);
});

test("list_artifacts returns ids, types and paths", async () => {
  const result: any = await listArtifactsTool.execute({}, ctx(root));
  assert.equal(result.isError, undefined);
  assert.match(result.output, /artifact_id: [a-z0-9]+/);
  assert.match(result.output, /type: markdown/);
  assert.match(result.output, /file: .*report\.md/);
});

test("show_artifact_to_user validates the artifact id", async () => {
  const status = await getArtifactsStatus();
  const id = status.artifacts[0].id;
  const shown: any = await showArtifactToUserTool.execute({ artifact_id: id }, ctx(root));
  assert.equal(shown.isError, undefined);
  assert.match(shown.output, new RegExp(`artifact_id=${id}`));

  const missing: any = await showArtifactToUserTool.execute({ artifact_id: "doesnotexist" }, ctx(root));
  assert.equal(missing.isError, true);
  assert.match(missing.output, /was not found/);
});

test("updateArtifact and deleteArtifact keep the registry in sync", async () => {
  const status = await getArtifactsStatus();
  const id = status.artifacts[0].id;
  const updated = await updateArtifact(id, { title: "Renamed report" });
  assert.equal(updated.title, "Renamed report");

  const deleted = await deleteArtifact(id);
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.artifacts.length, 0);
  const after = await getArtifactsStatus();
  assert.equal(after.count, 0);
});
