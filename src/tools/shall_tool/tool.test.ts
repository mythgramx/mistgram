import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shallTool } from "./tool.ts";
import { killSessionShells } from "./shell.ts";

const ctx = (dir: string, sessionId = "shalltest") => ({
  workspace: dir,
  sessionId,
  signal: new AbortController().signal,
  model: {},
});

test("shall_tool runs commands and reports the exit code", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const res: any = await shallTool.execute({ command: "echo hello-mistgram" }, ctx(dir));
  assert.match(res.output, /hello-mistgram/);
  assert.match(res.output, /exit code: 0/);
  killSessionShells("shalltest");
  await rm(dir, { recursive: true, force: true });
});

test("shall_tool keeps cwd between calls in the same session", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  await shallTool.execute({ command: `cd ${JSON.stringify(dir)}`, session_name: "cwd" }, ctx(dir, "shallcwd"));
  const res: any = await shallTool.execute({ command: "pwd", session_name: "cwd" }, ctx(dir, "shallcwd"));
  assert.match(res.output, new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  killSessionShells("shallcwd");
  await rm(dir, { recursive: true, force: true });
});

test("shall_tool marks non-zero exits as errors", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const res: any = await shallTool.execute({ command: "exit 3" }, ctx(dir, "shallfail"));
  assert.equal(res.isError, true);
  assert.match(res.output, /exit code: 3/);
  killSessionShells("shallfail");
  await rm(dir, { recursive: true, force: true });
});

test("shall_tool enforces the timeout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const res: any = await shallTool.execute({ command: "sleep 5", timeout: 1 }, ctx(dir, "shalltimeout"));
  assert.equal(res.isError, true);
  assert.match(res.output, /timed out/);
  killSessionShells("shalltimeout");
  await rm(dir, { recursive: true, force: true });
});
