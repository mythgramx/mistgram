import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { grep } from "./tool.ts";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

test("grep finds matches with file:line:content", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  await mkdir(join(dir, "src"));
  await writeFile(join(dir, "src", "a.ts"), "const needle = 1;\nconst other = 2;\n");
  await writeFile(join(dir, "src", "b.md"), "needle in markdown\n");
  const res: any = await grep.execute({ pattern: "needle", path: dir }, ctx(dir));
  assert.match(res.output, /a\.ts:1:/);
  assert.match(res.output, /b\.md:1:/);
  await rm(dir, { recursive: true, force: true });
});

test("grep honors include glob and regex syntax", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  await writeFile(join(dir, "a.ts"), "function foo() {}\n");
  await writeFile(join(dir, "b.py"), "function foo() {}\n");
  const res: any = await grep.execute({ pattern: "function\\s+\\w+", path: dir, include: "*.ts" }, ctx(dir));
  assert.match(res.output, /a\.ts:1:/);
  assert.doesNotMatch(res.output, /b\.py/);
  await rm(dir, { recursive: true, force: true });
});

test("grep returns a clear message when nothing matches", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  await writeFile(join(dir, "a.txt"), "hello");
  const res: any = await grep.execute({ pattern: "zzz-nope", path: dir }, ctx(dir));
  assert.match(res.output, /No matches/);
  await rm(dir, { recursive: true, force: true });
});
