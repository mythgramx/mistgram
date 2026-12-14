import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

let root = "";
let presentDesignTool: typeof import("./tool.ts").presentDesignTool;
let getDesignsStatus: typeof import("../../designs/index.ts").getDesignsStatus;
let updateDesign: typeof import("../../designs/index.ts").updateDesign;
let deleteDesign: typeof import("../../designs/index.ts").deleteDesign;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "mist-designs-"));
  process.env.MISTGRAM_ROOT = root;
  ({ presentDesignTool } = await import("./tool.ts"));
  ({ getDesignsStatus, updateDesign, deleteDesign } = await import("../../designs/index.ts"));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("present_design copies the HTML file into the designs store", async () => {
  const source = join(root, "mockup.html");
  await writeFile(source, "<!doctype html><html><body><h1>Mockup</h1></body></html>", "utf8");

  const result: any = await presentDesignTool.execute({ html_file_path: source }, ctx(root));
  assert.equal(result.isError, undefined, result.output);
  const id = /design_id=([a-z0-9]+)/.exec(result.output)?.[1];
  assert.ok(id);

  const status = await getDesignsStatus();
  assert.equal(status.count, 1);
  assert.equal(status.designs[0].id, id);
  assert.equal(status.designs[0].name, "mockup");
  assert.match(await readFile(status.designs[0].file, "utf8"), /Mockup/);
});

test("presenting the same source path updates the stored design instead of duplicating it", async () => {
  const source = join(root, "mockup.html");
  await writeFile(source, "<!doctype html><html><body><h1>Mockup v2</h1></body></html>", "utf8");
  const result: any = await presentDesignTool.execute({ html_file_path: source }, ctx(root));
  assert.equal(result.isError, undefined, result.output);
  const status = await getDesignsStatus();
  assert.equal(status.count, 1);
  assert.match(await readFile(status.designs[0].file, "utf8"), /Mockup v2/);
});

test("present_design rejects non-HTML files", async () => {
  const source = join(root, "notes.md");
  await writeFile(source, "# notes", "utf8");
  const result: any = await presentDesignTool.execute({ html_file_path: source }, ctx(root));
  assert.equal(result.isError, true);
  assert.match(result.output, /HTML files/);
});

test("updateDesign renames and deleteDesign removes the stored design", async () => {
  const status = await getDesignsStatus();
  const id = status.designs[0].id;
  const renamed = await updateDesign(id, { name: "Dashboard mockup" });
  assert.equal(renamed.name, "Dashboard mockup");

  const deleted = await deleteDesign(id);
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.designs.length, 0);
});
