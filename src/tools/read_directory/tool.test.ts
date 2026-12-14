import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDirectory } from "./tool.ts";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

test("read_directory reads nested text files and skips node_modules", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  await mkdir(join(dir, "src"), { recursive: true });
  await mkdir(join(dir, "node_modules/pkg"), { recursive: true });
  await writeFile(join(dir, "src", "a.ts"), "export const a = 1;");
  await writeFile(join(dir, "node_modules", "pkg", "index.js"), "module.exports = 1;");
  const res: any = await readDirectory.execute({ directory_path: dir }, ctx(dir));
  assert.match(res.output, /src\/a\.ts/);
  assert.doesNotMatch(res.output, /node_modules/);
  await rm(dir, { recursive: true, force: true });
});

test("read_directory honors read_only_files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  await mkdir(join(dir, "src"), { recursive: true });
  await writeFile(join(dir, "top.md"), "# top");
  await writeFile(join(dir, "src", "deep.md"), "# deep");
  const res: any = await readDirectory.execute({ directory_path: dir, read_only_files: true }, ctx(dir));
  assert.match(res.output, /top\.md/);
  assert.doesNotMatch(res.output, /deep\.md/);
  await rm(dir, { recursive: true, force: true });
});
