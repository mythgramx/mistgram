import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyPatch } from "./tool.ts";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

test("apply_patch adds, updates and deletes files in one patch", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const a = join(dir, "a.txt");
  const b = join(dir, "b.txt");
  await writeFile(a, "one\ntwo\nthree\n");
  await writeFile(b, "bye\n");
  const patch = [
    "*** Begin Patch",
    `*** Add File: ${join(dir, "new.txt")}`,
    "+fresh",
    `*** Update File: ${a}`,
    "@@",
    " one",
    "-two",
    "+TWO",
    " three",
    `*** Delete File: ${b}`,
    "*** End Patch",
  ].join("\n");
  const res: any = await applyPatch.execute({ input: patch }, ctx(dir));
  assert.match(res.output, /Patch applied successfully/);
  assert.equal(await readFile(a, "utf8"), "one\nTWO\nthree\n");
  assert.equal(await readFile(join(dir, "new.txt"), "utf8"), "fresh\n");
  await assert.rejects(() => stat(b));
  await rm(dir, { recursive: true, force: true });
});

test("apply_patch moves a file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const from = join(dir, "old.txt");
  const to = join(dir, "sub/new.txt");
  await writeFile(from, "content\n");
  const patch = [`*** Begin Patch`, `*** Update File: ${from}`, `*** Move to: ${to}`, "@@", " content", "*** End Patch"].join("\n");
  await applyPatch.execute({ input: patch }, ctx(dir));
  assert.equal(await readFile(to, "utf8"), "content\n");
  await assert.rejects(() => stat(from));
  await rm(dir, { recursive: true, force: true });
});

test("apply_patch is atomic: a bad hunk changes nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const a = join(dir, "a.txt");
  await writeFile(a, "keep me\n");
  const patch = [
    "*** Begin Patch",
    `*** Update File: ${a}`,
    "@@",
    "-missing line",
    "+replacement",
    "*** End Patch",
  ].join("\n");
  const res: any = await applyPatch.execute({ input: patch }, ctx(dir));
  assert.equal(res.isError, true);
  assert.match(res.output, /could not be applied/);
  assert.equal(await readFile(a, "utf8"), "keep me\n");
  await rm(dir, { recursive: true, force: true });
});

test("apply_patch rejects relative paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const patch = ["*** Begin Patch", "*** Add File: rel.txt", "+x", "*** End Patch"].join("\n");
  await assert.rejects(() => applyPatch.execute({ input: patch }, ctx(dir)), /absolute/);
  await rm(dir, { recursive: true, force: true });
});
