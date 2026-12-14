import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Jimp } from "jimp";
import { readImage } from "./tool.ts";

const ctx = (dir: string, model: any = { vision: true }) => ({
  workspace: dir,
  sessionId: "t",
  signal: new AbortController().signal,
  model,
});

test("read_image attaches a local image as a data URL", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const file = join(dir, "pixel.png");
  await new Jimp({ width: 2, height: 2, color: 0xff0000ff }).write(file);
  const res: any = await readImage.execute({ file_path: file }, ctx(dir));
  assert.equal(res.images.length, 1);
  assert.match(res.images[0], /^data:image\/png;base64,/);
  await rm(dir, { recursive: true, force: true });
});

test("read_image refuses when the model has no vision", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const res: any = await readImage.execute({ file_path: join(dir, "x.png") }, ctx(dir, { vision: false }));
  assert.equal(res.isError, true);
  assert.match(res.output, /does not support image inputs/);
  await rm(dir, { recursive: true, force: true });
});
