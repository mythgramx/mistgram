import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strReplace } from "./tool.ts";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

test("str_replace deletes the matched lines and inserts the replacement", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const file = join(dir, "a.ts");
  await writeFile(file, "line1\nconst old = 1;\nline3\n");
  const res: any = await strReplace.execute({ file_path: file, old_string: "const old = 1;\n", new_string: "const neu = 2;\n" }, ctx(dir));
  assert.match(res.output, /Replaced 1 occurrence/);
  assert.equal(await readFile(file, "utf8"), "line1\nconst neu = 2;\nline3\n");
  await rm(dir, { recursive: true, force: true });
});

test("str_replace refuses ambiguous matches unless replace_all", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const file = join(dir, "a.txt");
  await writeFile(file, "x\nx\n");
  const bad: any = await strReplace.execute({ file_path: file, old_string: "x", new_string: "y" }, ctx(dir));
  assert.equal(bad.isError, true);
  assert.match(bad.output, /appears 2 times/);
  const good: any = await strReplace.execute({ file_path: file, old_string: "x", new_string: "y", replace_all: true }, ctx(dir));
  assert.equal(await readFile(file, "utf8"), "y\ny\n");
  assert.match(good.output, /Replaced 2 occurrences/);
  await rm(dir, { recursive: true, force: true });
});

test("str_replace reports a missing old_string", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const file = join(dir, "a.txt");
  await writeFile(file, "hello\n");
  const res: any = await strReplace.execute({ file_path: file, old_string: "nope", new_string: "x" }, ctx(dir));
  assert.equal(res.isError, true);
  assert.match(res.output, /not found/);
  await rm(dir, { recursive: true, force: true });
});
