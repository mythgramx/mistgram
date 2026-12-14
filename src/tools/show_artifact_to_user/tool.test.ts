import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

let root = "";
let showArtifactToUserTool: typeof import("./tool.ts").showArtifactToUserTool;
let saveArtifactFromPath: typeof import("../../artifacts/index.ts").saveArtifactFromPath;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "mist-show-artifact-"));
  process.env.MISTGRAM_ROOT = root;
  ({ showArtifactToUserTool } = await import("./tool.ts"));
  ({ saveArtifactFromPath } = await import("../../artifacts/index.ts"));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("show_artifact_to_user presents a saved artifact", async () => {
  const source = join(root, "report.md");
  await writeFile(source, "# Report\n", "utf8");
  const artifact = await saveArtifactFromPath({
    filePath: source,
    title: "Report",
    description: "A report to present.",
    type: "markdown",
  });

  const result: any = await showArtifactToUserTool.execute({ artifact_id: ` ${artifact.id} ` }, ctx(root));
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, new RegExp(`artifact_id=${artifact.id}`));
  assert.match(result.output, /Showing “Report”/);
  assert.ok(result.output.includes(artifact.file));
});

test("show_artifact_to_user reports unknown ids", async () => {
  const result: any = await showArtifactToUserTool.execute({ artifact_id: "missing-artifact" }, ctx(root));
  assert.equal(result.isError, true);
  assert.match(result.output, /was not found/);
});
