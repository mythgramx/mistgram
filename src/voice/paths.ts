import { join, resolve } from "node:path";
import { datadir } from "../datadir/index.ts";

/**
 * Everything the voice feature owns lives under `<datadir>/voice/`:
 *
 *   env/            Python environment (venv, or a `pip --target` folder when venv is unavailable)
 *   env.json        which mode the environment uses and the interpreter that runs it
 *   voices/         downloaded Piper voices (<voice-id>.onnx + .onnx.json)
 *   audio/          generated WAVs served to the chat player
 *   piper_server.py the managed HTTP server (copied from src/voice/piper_server.py)
 *   server.json     last known server pid/port, for status and diagnostics
 *   piper.log       server stdout/stderr
 *
 * The env overrides exist for tests and headless runs, matching the other `MISTGRAM_*` knobs.
 */
const ROOT = resolve(process.env.MISTGRAM_VOICE_DIR ?? join(datadir.path, "voice"));

export const voicePaths = {
  root: ROOT,
  env: join(ROOT, "env"),
  envFile: join(ROOT, "env.json"),
  sitePackages: join(ROOT, "site-packages"),
  voices: resolve(process.env.MISTGRAM_PIPER_VOICE_DIR ?? join(ROOT, "voices")),
  audio: resolve(process.env.MISTGRAM_VOICE_AUDIO_DIR ?? join(ROOT, "audio")),
  script: join(ROOT, "piper_server.py"),
  serverFile: join(ROOT, "server.json"),
  log: join(ROOT, "piper.log"),
} as const;

/** An externally managed Piper server (tests, or a user running one by hand). */
export function externalPiperUrl(): string | null {
  const raw = process.env.MISTGRAM_PIPER_URL?.trim();
  return raw ? raw.replace(/\/+$/, "") : null;
}

/** Voice id override for headless runs and tests, where no settings row can be read. */
export function externalVoiceId(): string | null {
  const raw = process.env.MISTGRAM_PIPER_VOICE?.trim();
  return raw || null;
}
