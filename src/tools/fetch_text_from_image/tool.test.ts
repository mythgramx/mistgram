import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchTextFromImage } from "./tool.ts";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

test("fetch_text_from_image reports a missing local file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const res: any = await fetchTextFromImage.execute({ image_source: join(dir, "missing.png") }, ctx(dir));
  assert.equal(res.isError, true);
  assert.match(res.output, /not found/);
  await rm(dir, { recursive: true, force: true });
});

test("fetch_text_from_image rejects relative paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  await assert.rejects(() => fetchTextFromImage.execute({ image_source: "rel.png" }, ctx(dir)), /absolute/);
  await rm(dir, { recursive: true, force: true });
});
