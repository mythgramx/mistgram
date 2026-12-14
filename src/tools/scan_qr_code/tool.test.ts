import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import QRCode from "qrcode";
import { scanQrCode } from "./tool.ts";

const ctx = (dir: string) => ({ workspace: dir, sessionId: "t", signal: new AbortController().signal, model: {} });

test("scan_qr_code decodes a generated QR image", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const file = join(dir, "qr.png");
  await QRCode.toFile(file, "https://mistgram.example/hello", { width: 512 });
  const res: any = await scanQrCode.execute({ image_path: file }, ctx(dir));
  assert.match(res.output, /https:\/\/mistgram\.example\/hello/);
  await rm(dir, { recursive: true, force: true });
});

test("scan_qr_code reports when no QR code is present", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mist-"));
  const file = join(dir, "blank.png");
  await QRCode.toFile(join(dir, "blank-src.png"), "x", { width: 100 });
  const { Jimp } = await import("jimp");
  await new Jimp({ width: 40, height: 40, color: 0xffffffff }).write(file);
  const res: any = await scanQrCode.execute({ image_path: file }, ctx(dir));
  assert.equal(res.isError, true);
  await rm(dir, { recursive: true, force: true });
});
