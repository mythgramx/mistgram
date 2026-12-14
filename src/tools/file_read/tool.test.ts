import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileRead } from "./tool.ts";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

test("file_read reads a line range with line numbers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const file = join(dir, "f.txt");
  await writeFile(file, "a\nb\nc\nd\n");
  const res: any = await fileRead.execute({ file_path: file, offset: 2, limit: 2, return_line_number: true }, ctx(dir));
  assert.match(res.output, /first_line=2 last_line=3 total_lines=4/);
  assert.match(res.output, /     2  b/);
  assert.match(res.output, /     3  c/);
  assert.doesNotMatch(res.output, /a\n/);
  await rm(dir, { recursive: true, force: true });
});

test("file_read reports missing files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const res: any = await fileRead.execute({ file_path: join(dir, "nope.txt") }, ctx(dir));
  assert.equal(res.isError, true);
  await rm(dir, { recursive: true, force: true });
});
