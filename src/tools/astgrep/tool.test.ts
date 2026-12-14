import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { astgrep } from "./tool.ts";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

test("astgrep matches a TypeScript function structurally", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  await writeFile(join(dir, "a.ts"), "function greet(name) {\n  return name;\n}\n");
  const res: any = await astgrep.execute({ pattern: "function $NAME($ARGS) { $BODY }", path: dir }, ctx(dir));
  assert.match(res.output, /a\.ts:1/);
  assert.match(res.output, /greet/);
  await rm(dir, { recursive: true, force: true });
});

test("astgrep falls back to structural regex for unsupported languages", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  await writeFile(join(dir, "a.py"), "def greet(name):\n    return name\n");
  const res: any = await astgrep.execute({ pattern: "def $NAME($ARGS):", path: dir, language: "python" }, ctx(dir));
  assert.match(res.output, /a\.py:1/);
  await rm(dir, { recursive: true, force: true });
});
