import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { datadir } from "../datadir/index.ts";
import { voicePaths } from "./paths.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("voice-catalog");

const DEFAULT_CATALOG_URL =
  "https://huggingface.co/rhasspy/piper-voices/resolve/main/voices.json?download=true";
const VOICE_BASE_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main/";
const CACHE_FILE = join(datadir.cache, "piper-voices.json");
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

export type VoiceQuality = "x_low" | "low" | "medium" | "high" | string;

export interface VoiceCatalogEntry {
  id: string;
  name: string;
  quality: VoiceQuality;
  numSpeakers: number;
  language: {
    code: string;
    family: string;
    region: string;
    nameEnglish: string;
    nameNative: string;
    countryEnglish: string;
  };
  /** Size of the model and its config, which is what a download actually fetches. */
  sizeBytes: number;
  files: { path: string; sizeBytes: number }[];
  aliases: string[];
}

export interface VoiceCatalog {
  entries: VoiceCatalogEntry[];
  fetchedAt: number | null;
  source: "network" | "cache" | "empty";
  error: string | null;
}

/** A voice present in the local voices directory. */
export interface DownloadedVoice {
  id: string;
  sampleRate: number;
  numSpeakers: number;
  speakers: { id: number; name: string }[];
  language: { code: string; nameEnglish: string; nameNative: string };
  sizeBytes: number;
}

function catalogUrl(): string {
  return process.env.MISTGRAM_PIPER_CATALOG_URL?.trim() || DEFAULT_CATALOG_URL;
}

function normalizeEntry(id: string, raw: Record<string, unknown>): VoiceCatalogEntry | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$/.test(id)) return null;
  const language = (raw.language ?? {}) as Record<string, unknown>;
  const files: { path: string; sizeBytes: number }[] = [];
  const rawFiles = (raw.files ?? {}) as Record<string, { size_bytes?: number }>;
  for (const [path, info] of Object.entries(rawFiles)) {
    if (!path.endsWith(".onnx") && !path.endsWith(".onnx.json")) continue;
    files.push({ path, sizeBytes: Number(info?.size_bytes ?? 0) || 0 });
  }
  if (!files.some((file) => file.path.endsWith(".onnx"))) return null;
  return {
    id,
    name: String(raw.name ?? id),
    quality: String(raw.quality ?? ""),
    numSpeakers: Math.max(1, Number(raw.num_speakers ?? 1) || 1),
    language: {
      code: String(language.code ?? ""),
      family: String(language.family ?? ""),
      region: String(language.region ?? ""),
      nameEnglish: String(language.name_english ?? ""),
      nameNative: String(language.name_native ?? ""),
      countryEnglish: String(language.country_english ?? ""),
    },
    sizeBytes: files.reduce((sum, file) => sum + file.sizeBytes, 0),
    files,
    aliases: Array.isArray(raw.aliases) ? raw.aliases.map(String) : [],
  };
}

function readCache(): { fetchedAt: number; entries: VoiceCatalogEntry[] } | null {
  try {
    const parsed = JSON.parse(readFileSync(CACHE_FILE, "utf8")) as {
      fetchedAt?: number;
      entries?: VoiceCatalogEntry[];
    };
    if (!Array.isArray(parsed.entries) || !parsed.entries.length) return null;
    return { fetchedAt: Number(parsed.fetchedAt ?? 0), entries: parsed.entries };
  } catch {
    return null;
  }
}

let cached: VoiceCatalog | null = null;

/**
 * The Piper voice catalogue (194 voices) from the rhasspy/piper-voices repository.
 * Cached for a day in `<datadir>/cache`; a network failure falls back to the cached copy so the
 * Settings page still lists and downloads voices offline.
 */
export async function loadVoiceCatalog(force = false): Promise<VoiceCatalog> {
  if (!force && cached && Date.now() - (cached.fetchedAt ?? 0) < CACHE_TTL_MS) return cached;
  const disk = readCache();
  if (!force && disk && Date.now() - disk.fetchedAt < CACHE_TTL_MS) {
    cached = { entries: disk.entries, fetchedAt: disk.fetchedAt, source: "cache", error: null };
    return cached;
  }

  try {
    const res = await fetch(catalogUrl(), { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} from the voice catalogue`);
    const raw = (await res.json()) as Record<string, Record<string, unknown>>;
    const entries: VoiceCatalogEntry[] = [];
    for (const [id, value] of Object.entries(raw)) {
      const entry = normalizeEntry(id, value ?? {});
      if (entry) entries.push(entry);
    }
    if (!entries.length) throw new Error("The voice catalogue was empty");
    entries.sort(
      (a, b) =>
        a.language.nameEnglish.localeCompare(b.language.nameEnglish) ||
        a.language.code.localeCompare(b.language.code) ||
        a.name.localeCompare(b.name) ||
        a.quality.localeCompare(b.quality),
    );
    const fetchedAt = Date.now();
    mkdirSync(datadir.cache, { recursive: true });
    writeFileSync(CACHE_FILE, JSON.stringify({ fetchedAt, entries }), "utf8");
    cached = { entries, fetchedAt, source: "network", error: null };
    return cached;
  } catch (err) {
    const message = (err as Error).message;
    log.warn(`voice catalogue unavailable: ${message}`);
    if (disk) {
      cached = { entries: disk.entries, fetchedAt: disk.fetchedAt, source: "cache", error: message };
      return cached;
    }
    cached = { entries: [], fetchedAt: null, source: "empty", error: message };
    return cached;
  }
}

export interface CatalogQuery {
  query?: string;
  language?: string;
  quality?: string;
  /** Only voices that are not downloaded yet. */
  exclude?: Set<string>;
}

/** Filter by free text (id, language, country), language code/family and quality. */
export function searchCatalog(entries: VoiceCatalogEntry[], options: CatalogQuery = {}): VoiceCatalogEntry[] {
  const needle = options.query?.trim().toLowerCase() ?? "";
  const language = options.language?.trim().toLowerCase() ?? "";
  const quality = options.quality?.trim().toLowerCase() ?? "";
  return entries.filter((entry) => {
    if (options.exclude?.has(entry.id)) return false;
    if (quality && entry.quality !== quality) return false;
    if (language && entry.language.code.toLowerCase() !== language && entry.language.family.toLowerCase() !== language) {
      return false;
    }
    if (!needle) return true;
    return (
      entry.id.toLowerCase().includes(needle) ||
      entry.language.nameEnglish.toLowerCase().includes(needle) ||
      entry.language.nameNative.toLowerCase().includes(needle) ||
      entry.language.countryEnglish.toLowerCase().includes(needle) ||
      entry.name.toLowerCase().includes(needle)
    );
  });
}

/** Voices downloaded into the voices directory, read straight from their config files. */
export function downloadedVoices(): DownloadedVoice[] {
  if (!existsSync(voicePaths.voices)) return [];
  const out: DownloadedVoice[] = [];
  for (const name of readdirSync(voicePaths.voices)) {
    if (!name.endsWith(".onnx.json")) continue;
    const id = name.slice(0, -".onnx.json".length);
    const model = join(voicePaths.voices, `${id}.onnx`);
    if (!existsSync(model)) continue;
    let config: Record<string, unknown> = {};
    try {
      config = JSON.parse(readFileSync(join(voicePaths.voices, name), "utf8")) as Record<string, unknown>;
    } catch {
      config = {};
    }
    const audio = (config.audio ?? {}) as Record<string, unknown>;
    const language = (config.language ?? {}) as Record<string, unknown>;
    const speakerMap = (config.speaker_id_map ?? {}) as Record<string, number>;
    const numSpeakers = Math.max(1, Number(config.num_speakers ?? 1) || 1);
    const byId = new Map<number, string>();
    for (const [speaker, value] of Object.entries(speakerMap)) byId.set(Number(value), speaker);
    let sizeBytes = 0;
    for (const path of [model, join(voicePaths.voices, name)]) {
      try {
        sizeBytes += statSync(path).size;
      } catch {
        // A partially removed voice is still listed with the size it has.
      }
    }
    out.push({
      id,
      sampleRate: Number(audio.sample_rate ?? 0) || 0,
      numSpeakers,
      speakers: Array.from({ length: numSpeakers }, (_, index) => ({
        id: index,
        name: byId.get(index) ?? `Speaker ${index}`,
      })),
      language: {
        code: String(language.code ?? ""),
        nameEnglish: String(language.name_english ?? ""),
        nameNative: String(language.name_native ?? ""),
      },
      sizeBytes,
    });
  }
  return out.toSorted((a, b) => a.id.localeCompare(b.id));
}

export function voiceExists(id: string): boolean {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$/.test(id)) return false;
  return (
    existsSync(join(voicePaths.voices, `${id}.onnx`)) &&
    existsSync(join(voicePaths.voices, `${id}.onnx.json`))
  );
}

export interface DownloadProgress {
  voice: string;
  status: "running" | "done" | "error";
  received: number;
  total: number;
  error: string | null;
}

async function streamToFile(url: string, target: string, onChunk: (bytes: number) => void): Promise<number> {
  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} while downloading ${url}`);
  const sink = createWriteStream(target);
  let written = 0;
  const reader = res.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      written += value.byteLength;
      onChunk(value.byteLength);
      if (!sink.write(value)) {
        await new Promise<void>((resolve) => sink.once("drain", () => resolve()));
      }
    }
  } finally {
    await new Promise<void>((resolve) => sink.end(() => resolve()));
  }
  return written;
}

/**
 * Download a voice's model and config from Hugging Face.
 *
 * Files stream to `<name>.part` and are renamed only when the byte count matches the catalogue,
 * so an interrupted download never leaves a half model that Piper would try to load.
 */
export async function downloadVoice(
  entry: VoiceCatalogEntry,
  onProgress: (progress: DownloadProgress) => void,
): Promise<DownloadedVoice> {
  mkdirSync(voicePaths.voices, { recursive: true });
  const total = entry.sizeBytes;
  let received = 0;
  const report = (status: DownloadProgress["status"], error: string | null = null) =>
    onProgress({ voice: entry.id, status, received, total, error });

  report("running");
  try {
    for (const file of entry.files) {
      const name = file.path.split("/").pop() ?? file.path;
      const target = join(voicePaths.voices, name);
      const part = `${target}.part`;
      rmSync(part, { force: true });
      const written = await streamToFile(`${VOICE_BASE_URL}${file.path}?download=true`, part, (bytes) => {
        received += bytes;
        report("running");
      });
      if (file.sizeBytes > 0 && written !== file.sizeBytes) {
        rmSync(part, { force: true });
        throw new Error(`Downloaded ${written} of ${file.sizeBytes} bytes for ${name}. Try again.`);
      }
      renameSync(part, target);
    }
    const voice = downloadedVoices().find((item) => item.id === entry.id);
    if (!voice) throw new Error("The voice files were written but could not be read back.");
    report("done");
    log.info(`downloaded ${entry.id} (${received} bytes)`);
    return voice;
  } catch (err) {
    report("error", (err as Error).message);
    throw err;
  }
}

/** Remove a voice's files. The running server reloads lazily, so no restart is needed. */
export function deleteVoiceFiles(id: string): boolean {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$/.test(id)) return false;
  let deleted = false;
  for (const name of [`${id}.onnx`, `${id}.onnx.json`, `${id}.MODEL_CARD`]) {
    const path = join(voicePaths.voices, name);
    if (!existsSync(path)) continue;
    rmSync(path, { force: true });
    deleted = true;
  }
  return deleted;
}
