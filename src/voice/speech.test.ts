import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The module resolves its paths at import time, so isolate them before loading it.
const root = await mkdtemp(join(tmpdir(), "mist-voice-speech-"));
process.env.MISTGRAM_VOICE_DIR = join(root, "voice");

const { audioFilePath, pruneAudio, speakableText, storeAudio, wavDurationMs } = await import("./speech.ts");

/** A minimal 16-bit mono PCM WAV: 8000 Hz, one second of silence. */
function wav(seconds = 1): Buffer {
  const byteRate = 8000 * 2;
  const dataSize = byteRate * seconds;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(8000, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

test("speakableText drops code, tables and markup but keeps prose", () => {
  const markdown = [
    "# Heading",
    "",
    "The agent answers **plainly** and keeps `inline code` readable.",
    "",
    "```ts",
    "const secret = 42;",
    "```",
    "",
    "| a | b |",
    "| --- | --- |",
    "| 1 | 2 |",
    "",
    "See [the docs](https://example.com/docs) and https://example.com/raw.",
    "",
    "![diagram](https://example.com/diagram.png)",
    "- first item",
    "- second item",
  ].join("\n");

  const spoken = speakableText(markdown);
  assert.match(spoken, /The agent answers plainly and keeps inline code readable\./);
  assert.match(spoken, /See the docs and/);
  assert.match(spoken, /first item/);
  assert.doesNotMatch(spoken, /const secret/);
  assert.doesNotMatch(spoken, /\| ---/);
  assert.doesNotMatch(spoken, /https:\/\//);
  assert.doesNotMatch(spoken, /diagram\.png/);
  assert.doesNotMatch(spoken, /\*\*/);
  assert.doesNotMatch(spoken, /^#/m);
});

test("speakableText keeps snake_case identifiers intact", () => {
  const spoken = speakableText("Set context_window to 200000 before the run.");
  assert.match(spoken, /context_window/);
});

test("speakableText clips on a sentence boundary near the limit", () => {
  const text = `${"a".repeat(60)}. ${"b".repeat(60)}. ${"c".repeat(200)}.`;
  const spoken = speakableText(text, 150);
  assert.ok(spoken.length <= 150);
  assert.ok(spoken.endsWith("."));
  assert.doesNotMatch(spoken, /c{5}/);
});

test("speakableText returns an empty string for a reply with nothing to say", () => {
  assert.equal(speakableText("```\ncode only\n```"), "");
  assert.equal(speakableText("   \n\n  "), "");
});

test("wavDurationMs reads the length of a PCM clip and rejects anything else", () => {
  assert.equal(wavDurationMs(wav(2)), 2000);
  assert.equal(wavDurationMs(Buffer.from("not a wav file at all")), 0);
  assert.equal(wavDurationMs(Buffer.alloc(0)), 0);
});

test("storeAudio writes a clip that audioFilePath resolves and the router can serve", async () => {
  const clip = storeAudio(wav(1));
  assert.match(clip.id, /^speech_[a-z0-9]+_[a-f0-9]+$/);
  assert.equal(clip.fileName, `${clip.id}.wav`);
  assert.equal(clip.durationMs, 1000);
  assert.ok(clip.sizeBytes > 44);

  const resolved = audioFilePath(clip.fileName);
  assert.equal(resolved, clip.path);
});

test("audioFilePath refuses traversal and unknown names", async () => {
  assert.equal(audioFilePath("../secrets.wav"), null);
  assert.equal(audioFilePath("speech_abc.wav"), null);
  assert.equal(audioFilePath("speech_0123456789_abcdef0123.mp3"), null);
  assert.equal(audioFilePath("speech_0123456789_abcdef0123.wav"), null);
});

test("pruneAudio deletes clips older than a week and keeps recent ones", async () => {
  const dir = join(root, "voice", "audio");
  await mkdir(dir, { recursive: true });
  const old = join(dir, "speech_old_0000000000.wav");
  await writeFile(old, wav(1));
  const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  await utimes(old, eightDaysAgo, eightDaysAgo);

  const fresh = storeAudio(wav(1));
  pruneAudio(true);

  const names = await readdir(dir);
  assert.ok(!names.includes("speech_old_0000000000.wav"));
  assert.ok(names.includes(fresh.fileName));
});
