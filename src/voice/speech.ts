import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { voicePaths } from "./paths.ts";
import type { VoiceSettings } from "./settings.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("voice-speech");

const SYNTHESIZE_TIMEOUT_MS = 180_000;
const MAX_AUDIO_FILES = 240;
const MAX_AUDIO_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Turn an assistant answer into something worth listening to.
 *
 * Code, tables, diagrams and raw URLs sound like noise, so they are dropped; links keep their
 * label and inline code keeps its text. The result is clipped at `maxChars` on a sentence boundary
 * because a five-minute monologue is not a useful narration of a chat reply.
 */
export function speakableText(markdown: string, maxChars = 6000): string {
  let text = markdown.replace(/\r\n?/g, "\n");

  // Fenced code blocks and HTML comments are not speech.
  text = text.replace(/```[\s\S]*?```/g, " ");
  text = text.replace(/~~~[\s\S]*?~~~/g, " ");
  text = text.replace(/<!--[\s\S]*?-->/g, " ");
  text = text.replace(/<[^>]+>/g, " ");

  // Markdown tables: a row of pipes read aloud is gibberish.
  text = text
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      if (/^\|.*\|$/.test(trimmed)) return false;
      if (/^\s*[-:|\s]{5,}$/.test(trimmed) && trimmed.includes("|")) return false;
      return true;
    })
    .join("\n");

  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, " "); // images
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1"); // links keep their label
  text = text.replace(/`([^`]+)`/g, "$1");
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, ""); // headings
  text = text.replace(/^\s{0,3}>\s?/gm, ""); // quotes
  text = text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, ""); // list markers
  text = text.replace(/^\s*([-*_])\s*\1\s*\1[\s\S]*?$/gm, " "); // horizontal rules
  // Emphasis markers only: underscores are left alone so `snake_case` stays readable.
  text = text.replace(/(\*\*|__|~~|\*)(?=\S)/g, "").replace(/(\S)(\*\*|__|~~|\*)/g, "$1");
  text = text.replace(/https?:\/\/\S+/g, " "); // bare URLs
  text = text.replace(/[ \t]+/g, " ");
  text = text.replace(/\n{2,}/g, "\n");
  text = text.replace(/[ \t]*\n[ \t]*/g, " ");
  text = text.trim();

  if (!text) return "";
  if (text.length <= maxChars) return text;

  const clipped = text.slice(0, maxChars);
  const boundary = Math.max(
    clipped.lastIndexOf(". "),
    clipped.lastIndexOf("! "),
    clipped.lastIndexOf("? "),
    clipped.lastIndexOf("\n"),
  );
  return (boundary > maxChars * 0.5 ? clipped.slice(0, boundary + 1) : clipped).trim();
}

/** Duration of a PCM WAV buffer, in milliseconds. Returns 0 for anything unexpected. */
export function wavDurationMs(buffer: Buffer): number {
  if (buffer.length < 44 || buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
    return 0;
  }
  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt " && body + 16 <= buffer.length) {
      byteRate = buffer.readUInt32LE(body + 8);
    } else if (id === "data") {
      dataSize = Math.min(size, buffer.length - body);
      break;
    }
    offset = body + size + (size % 2);
  }
  if (!byteRate || !dataSize) return 0;
  return Math.round((dataSize / byteRate) * 1000);
}

export interface SynthesisRequest {
  baseUrl: string;
  text: string;
  voice: string | null;
  settings: VoiceSettings;
  signal?: AbortSignal;
}

export interface SynthesisResult {
  buffer: Buffer;
  durationMs: number;
  voice: string;
}

/** Ask the local Piper server for WAV audio. */
export async function synthesize(request: SynthesisRequest): Promise<SynthesisResult> {
  const body: Record<string, unknown> = {
    text: request.text,
    length_scale: request.settings.lengthScale,
    noise_scale: request.settings.noiseScale,
    noise_w_scale: request.settings.noiseWScale,
    volume: request.settings.volume,
    sentence_silence: request.settings.sentenceSilence,
  };
  if (request.voice) body.voice = request.voice;
  if (request.settings.speakerId !== null) body.speaker_id = request.settings.speakerId;

  const timeout = AbortSignal.timeout(SYNTHESIZE_TIMEOUT_MS);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(`${request.baseUrl}/synthesize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (request.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    throw new Error(`Could not reach the Piper server: ${(err as Error).message}`, { cause: err });
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let detail = text.slice(0, 500);
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) detail = parsed.error;
    } catch {
      // Keep the raw body.
    }
    throw new Error(`Piper could not synthesize the text: ${detail || `HTTP ${res.status}`}`);
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error("Piper returned an empty audio file.");
  return {
    buffer,
    durationMs: wavDurationMs(buffer),
    voice: String(body.voice ?? "default"),
  };
}

export interface StoredAudio {
  id: string;
  path: string;
  fileName: string;
  sizeBytes: number;
  durationMs: number;
}

export function ensureAudioDir(): string {
  mkdirSync(voicePaths.audio, { recursive: true });
  return voicePaths.audio;
}

/** Store a generated WAV under `<datadir>/voice/audio` so the chat can stream it. */
export function storeAudio(buffer: Buffer): StoredAudio {
  const dir = ensureAudioDir();
  const id = `speech_${Date.now().toString(36)}_${randomBytes(5).toString("hex")}`;
  const fileName = `${id}.wav`;
  const path = join(dir, fileName);
  writeFileSync(path, buffer);
  return { id, path, fileName, sizeBytes: buffer.length, durationMs: wavDurationMs(buffer) };
}

/** Resolve a served file name, rejecting anything that is not a generated clip. */
export function audioFilePath(fileName: string): string | null {
  if (!/^[A-Za-z0-9_-]{6,80}\.wav$/.test(fileName)) return null;
  const path = join(voicePaths.audio, fileName);
  try {
    return statSync(path).isFile() ? path : null;
  } catch {
    return null;
  }
}

let lastPrune = 0;

/** Keep the audio folder bounded: newest 240 clips, nothing older than a week. */
export function pruneAudio(force = false): void {
  if (!force && Date.now() - lastPrune < 60_000) return;
  lastPrune = Date.now();
  let names: string[];
  try {
    names = readdirSync(voicePaths.audio).filter((name) => name.endsWith(".wav"));
  } catch {
    return;
  }
  const now = Date.now();
  const entries = names
    .map((name) => {
      const path = join(voicePaths.audio, name);
      try {
        const info = statSync(path);
        return { path, at: info.mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((entry): entry is { path: string; at: number } => Boolean(entry))
    .toSorted((a, b) => b.at - a.at);

  entries.forEach((entry, index) => {
    if (index < MAX_AUDIO_FILES && now - entry.at < MAX_AUDIO_AGE_MS) return;
    try {
      rmSync(entry.path, { force: true });
    } catch (err) {
      log.debug(`could not prune ${entry.path}: ${(err as Error).message}`);
    }
  });
}
