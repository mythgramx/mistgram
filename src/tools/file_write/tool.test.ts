import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileWrite } from "./tool.ts";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

test("file_write creates parent directories and writes content", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const res = await fileWrite.execute({ file_path: join(dir, "a/b/c.txt"), content: "hello" }, ctx(dir));
  assert.match(String((res as any).output), /Wrote 5 bytes/);
  assert.equal(await readFile(join(dir, "a/b/c.txt"), "utf8"), "hello");
  await rm(dir, { recursive: true, force: true });
});

test("file_write rejects relative paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  await assert.rejects(() => fileWrite.execute({ file_path: "rel.txt", content: "x" }, ctx(dir)), /absolute/);
  await rm(dir, { recursive: true, force: true });
});
