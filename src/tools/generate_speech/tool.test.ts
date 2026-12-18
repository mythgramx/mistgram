import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The voice module reads its paths at import time, so isolate them before loading the tool.
const root = await mkdtemp(join(tmpdir(), "mist-voice-"));
process.env.MISTGRAM_VOICE_DIR = join(root, "voice");
process.env.MISTGRAM_VOICE_AUDIO_DIR = join(root, "audio");
process.env.MISTGRAM_PIPER_VOICE_DIR = join(root, "voices");
delete process.env.MISTGRAM_PIPER_URL;
delete process.env.MISTGRAM_PIPER_VOICE;

const { generateSpeech } = await import("./tool.ts");
const { executeTool } = await import("../index.ts");

const TEST_VOICE = "en_US-test-medium";

/** A tiny but valid 16-bit PCM WAV, so the duration parser and the player get real bytes. */
function wav(seconds = 0.25, rate = 16000): Buffer {
  const samples = Math.round(rate * seconds);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(Math.sin(i / 12) * 4000), i * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function context(events: any[] = []) {
  return {
    workspace: root,
    sessionId: "test-session",
    signal: new AbortController().signal,
    model: {},
    toolCallId: "call_speech",
    emit: (event: any) => events.push(event),
  };
}

test("generate_speech reports how to install Piper when it is missing", async () => {
  const out = join(root, "not-installed");
  const res: any = await generateSpeech.execute({ speech: "Hello there.", output_directory: out }, context());
  assert.equal(res.isError, true);
  assert.match(res.output, /Settings → Voice/);
});

test("generate_speech rejects a relative output directory", async () => {
  const execution = await executeTool(
    "generate_speech",
    "call_relative",
    JSON.stringify({ speech: "Hello.", output_directory: "audio" }),
    context() as any,
  );
  assert.equal(execution.result.isError, true);
  assert.match(execution.result.output, /must be an absolute path/);
});

test("generate_speech writes a WAV file and emits the chat player event", async () => {
  // A real HTTP server standing in for the Piper process: the tool goes through the same
  // fetch → WAV → store → event path it uses in production.
  const requests: any[] = [];
  const server = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "healthy", piper: "test" }));
      return;
    }
    if (req.url === "/synthesize") {
      let body = "";
      req.on("data", (chunk) => (body += chunk.toString()));
      req.on("end", () => {
        requests.push(JSON.parse(body));
        const audio = wav();
        res.writeHead(200, { "content-type": "audio/wav", "content-length": String(audio.length) });
        res.end(audio);
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  process.env.MISTGRAM_PIPER_URL = `http://127.0.0.1:${port}`;
  process.env.MISTGRAM_PIPER_VOICE = TEST_VOICE;

  const voices = join(root, "voices");
  await mkdir(voices, { recursive: true });
  await writeFile(join(voices, `${TEST_VOICE}.onnx`), "model");
  await writeFile(
    join(voices, `${TEST_VOICE}.onnx.json`),
    JSON.stringify({ audio: { sample_rate: 16000 }, num_speakers: 1, language: { code: "en_US" } }),
  );

  const events: any[] = [];
  const out = join(root, "out");
  try {
    const res: any = await generateSpeech.execute(
      { speech: "Mistgram can speak this sentence.", output_directory: out },
      context(events) as any,
    );

    assert.equal(res.isError, undefined);
    const file = /File: (.+\.wav)/.exec(res.output)?.[1];
    assert.ok(file, `the result must name the written file: ${res.output}`);
    const audio = await readFile(file!);
    assert.equal(audio.toString("ascii", 0, 4), "RIFF");
    assert.ok(audio.length > 44);

    assert.equal(requests.length, 1);
    assert.equal(requests[0].text, "Mistgram can speak this sentence.");
    assert.equal(requests[0].voice, TEST_VOICE);

    assert.equal(events.length, 1);
    assert.equal(events[0].type, "speech");
    assert.equal(events[0].mode, "tool");
    assert.equal(events[0].path, file);
    assert.match(events[0].url, /^\/api\/voice\/audio\/speech_[a-z0-9_]+\.wav$/);
    assert.equal(events[0].durationMs, 250);
    assert.equal(events[0].toolCallId, "call_speech");
    assert.equal(events[0].autoPlay, true);
  } finally {
    delete process.env.MISTGRAM_PIPER_URL;
    delete process.env.MISTGRAM_PIPER_VOICE;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
