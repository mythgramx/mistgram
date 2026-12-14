import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "myth-attach-files-"));
process.env.MYTHGRAM_ROOT = root;

const { attachFilesTool } = await import("./tool.ts");
const { listAttachedFiles } = await import("../../attachments/index.ts");
const { datadir } = await import("../../datadir/index.ts");

const sessionId = "attachtest1234567890";

function context(events: unknown[]) {
  return {
    workspace: root,
    sessionId,
    signal: new AbortController().signal,
    model: {},
    toolCallId: "call_attach",
    emit: (event: unknown) => events.push(event),
  };
}

before(async () => {
  await mkdir(root, { recursive: true });
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("attach_files registers real files and emits the attachment event", async () => {
  const report = join(root, "report.md");
  const data = join(root, "data.csv");
  await writeFile(report, "# Report\n", "utf8");
  await writeFile(data, "a,b\n1,2\n", "utf8");

  const events: any[] = [];
  const result: any = await attachFilesTool.execute({ file_paths: [report, data] }, context(events));

  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /Attached 2 files/);
  assert.match(result.output, /attachment_id=/);

  const files = await listAttachedFiles(sessionId);
  assert.equal(files.length, 2);
  assert.deepEqual(files.map((file) => file.path).sort(), [data, report].sort());
  assert.equal(files.find((file) => file.path === report)?.mime, "text/markdown");

  const event = events.find((value) => value.type === "attached_files");
  assert.ok(event);
  assert.equal(event.toolCallId, "call_attach");
  assert.equal(event.files.length, 2);

  const registry = JSON.parse(
    await readFile(join(datadir.path, "attached-files", sessionId, "attachments.json"), "utf8"),
  );
  assert.equal(registry.files.length, 2);
});

test("attach_files reuses an existing attachment instead of duplicating it", async () => {
  const report = join(root, "report.md");
  const before = await listAttachedFiles(sessionId);
  await writeFile(report, "# Report\n\nUpdated content.\n", "utf8");
  const result: any = await attachFilesTool.execute({ file_paths: [report] }, context([]));
  assert.equal(result.isError, undefined, result.output);
  const after = await listAttachedFiles(sessionId);
  assert.equal(after.length, before.length);
  assert.equal(after.filter((file) => file.path === report).length, 1);
  assert.equal(after.find((file) => file.path === report)?.size, Buffer.byteLength("# Report\n\nUpdated content.\n"));
});

test("attach_files reports missing, relative and non-file paths", async () => {
  const folder = join(root, "folder");
  await mkdir(folder, { recursive: true });
  const events: any[] = [];
  const result: any = await attachFilesTool.execute(
    { file_paths: [join(root, "missing.txt"), "relative.txt", folder] },
    context(events),
  );
  assert.equal(result.isError, true);
  assert.match(result.output, /No files were attached/);
  assert.match(result.output, /not a file/);
  assert.match(result.output, /absolute/);
  assert.equal(events.length, 0);
});
