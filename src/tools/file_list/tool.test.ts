import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileList } from "./tool.ts";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

test("file_list lists directories first with absolute paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  await mkdir(join(dir, "sub"));
  await writeFile(join(dir, "a.txt"), "12345");
  const res: any = await fileList.execute({ path: dir }, ctx(dir));
  const lines = res.output.split("\n");
  assert.match(lines[0], /2 entries/);
  assert.match(lines[1], /sub\/\s+\(directory\)/);
  assert.match(lines[2], /a\.txt\s+5 B/);
  await rm(dir, { recursive: true, force: true });
});
