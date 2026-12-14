import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { glob } from "./tool.ts";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

test("glob finds files recursively and skips node_modules", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  await mkdir(join(dir, "src", "deep"), { recursive: true });
  await mkdir(join(dir, "node_modules"), { recursive: true });
  await writeFile(join(dir, "src", "deep", "x.ts"), "");
  await writeFile(join(dir, "node_modules", "y.ts"), "");
  const res: any = await glob.execute({ pattern: "**/*.ts", path: dir }, ctx(dir));
  assert.match(res.output, /src\/deep\/x\.ts/);
  assert.doesNotMatch(res.output, /node_modules/);
  await rm(dir, { recursive: true, force: true });
});
