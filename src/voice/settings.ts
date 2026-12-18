import { repo } from "../db/repo.ts";

/**
 * Voice settings, stored in the `settings` table next to every other preference.
 *
 * `enabled` is the feature switch (auto-speak a finished reply); `autoSpeak` lets a user keep the
 * tool and the manual player while silencing the automatic playback. Both default on, because the
 * feature only does anything once Piper is installed and a voice is selected.
 */
export interface VoiceSettings {
  enabled: boolean;
  autoSpeak: boolean;
  /** Selected voice id, e.g. `en_US-lessac-medium`. Null means "first downloaded voice". */
  voice: string | null;
  /** Speaking speed: above 1 is slower. */
  lengthScale: number;
  noiseScale: number;
  noiseWScale: number;
  volume: number;
  /** Seconds of silence between sentences. */
  sentenceSilence: number;
  /** Speaker of a multi-speaker voice; null uses the voice default. */
  speakerId: number | null;
  /** Local HTTP port for the managed Piper server. */
  port: number;
  /** Longest reply the automatic narration will read, in characters. */
  maxChars: number;
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  enabled: true,
  autoSpeak: true,
  voice: null,
  lengthScale: 1,
  noiseScale: 0.667,
  noiseWScale: 0.8,
  volume: 1,
  sentenceSilence: 0.15,
  speakerId: null,
  port: 5180,
  maxChars: 6000,
};

export const VOICE_SETTING_KEYS = {
  enabled: "voice_enabled",
  autoSpeak: "voice_auto_speak",
  voice: "voice_name",
  lengthScale: "voice_length_scale",
  noiseScale: "voice_noise_scale",
  noiseWScale: "voice_noise_w_scale",
  volume: "voice_volume",
  sentenceSilence: "voice_sentence_silence",
  speakerId: "voice_speaker_id",
  port: "voice_port",
  maxChars: "voice_max_chars",
} as const;

const MIN_PORT = 1024;
const MAX_PORT = 65_535;

function bool(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  const text = String(value).toLowerCase();
  if (text === "true" || text === "1") return true;
  if (text === "false" || text === "0") return false;
  return fallback;
}

function numberIn(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function integerIn(value: unknown, fallback: number, min: number, max: number): number {
  return Math.round(numberIn(value, fallback, min, max));
}

export function normalizeVoiceSettings(raw: Record<string, unknown>): VoiceSettings {
  const speakerRaw = raw.speakerId;
  const speaker = speakerRaw === null || speakerRaw === undefined || speakerRaw === "" ? null : Number(speakerRaw);
  const voice = typeof raw.voice === "string" && raw.voice.trim() ? raw.voice.trim() : null;
  return {
    enabled: bool(raw.enabled, DEFAULT_VOICE_SETTINGS.enabled),
    autoSpeak: bool(raw.autoSpeak, DEFAULT_VOICE_SETTINGS.autoSpeak),
    voice,
    lengthScale: Math.round(numberIn(raw.lengthScale, DEFAULT_VOICE_SETTINGS.lengthScale, 0.4, 2.5) * 100) / 100,
    noiseScale: Math.round(numberIn(raw.noiseScale, DEFAULT_VOICE_SETTINGS.noiseScale, 0, 1) * 1000) / 1000,
    noiseWScale: Math.round(numberIn(raw.noiseWScale, DEFAULT_VOICE_SETTINGS.noiseWScale, 0, 1) * 1000) / 1000,
    volume: Math.round(numberIn(raw.volume, DEFAULT_VOICE_SETTINGS.volume, 0, 1.5) * 100) / 100,
    sentenceSilence:
      Math.round(numberIn(raw.sentenceSilence, DEFAULT_VOICE_SETTINGS.sentenceSilence, 0, 3) * 100) / 100,
    speakerId: speaker !== null && Number.isFinite(speaker) && speaker >= 0 ? Math.round(speaker) : null,
    port: integerIn(raw.port, DEFAULT_VOICE_SETTINGS.port, MIN_PORT, MAX_PORT),
    maxChars: integerIn(raw.maxChars, DEFAULT_VOICE_SETTINGS.maxChars, 200, 20_000),
  };
}

function parseStored(raw: string | undefined): unknown {
  if (raw === undefined || raw === "") return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/**
 * Read the settings. A process without a writer thread (tests, a one-off script) has no database,
 * so a failed read falls back to the defaults instead of breaking the tool.
 */
export async function loadVoiceSettings(): Promise<VoiceSettings> {
  try {
    const all = await repo.allSettings();
    const read = (key: string) => parseStored(all[VOICE_SETTING_KEYS[key as keyof typeof VOICE_SETTING_KEYS]]);
    return normalizeVoiceSettings({
      enabled: read("enabled"),
      autoSpeak: read("autoSpeak"),
      voice: read("voice"),
      lengthScale: read("lengthScale"),
      noiseScale: read("noiseScale"),
      noiseWScale: read("noiseWScale"),
      volume: read("volume"),
      sentenceSilence: read("sentenceSilence"),
      speakerId: read("speakerId"),
      port: read("port"),
      maxChars: read("maxChars"),
    });
  } catch {
    return { ...DEFAULT_VOICE_SETTINGS };
  }
}

/** Merge a patch into the stored settings and return the normalized result. */
export async function saveVoiceSettings(patch: Record<string, unknown>): Promise<VoiceSettings> {
  const current = await loadVoiceSettings();
  const merged = normalizeVoiceSettings({
    enabled: "enabled" in patch ? patch.enabled : current.enabled,
    autoSpeak: "autoSpeak" in patch ? patch.autoSpeak : current.autoSpeak,
    voice: "voice" in patch ? patch.voice : current.voice,
    lengthScale: "lengthScale" in patch ? patch.lengthScale : current.lengthScale,
    noiseScale: "noiseScale" in patch ? patch.noiseScale : current.noiseScale,
    noiseWScale: "noiseWScale" in patch ? patch.noiseWScale : current.noiseWScale,
    volume: "volume" in patch ? patch.volume : current.volume,
    sentenceSilence: "sentenceSilence" in patch ? patch.sentenceSilence : current.sentenceSilence,
    speakerId: "speakerId" in patch ? patch.speakerId : current.speakerId,
    port: "port" in patch ? patch.port : current.port,
    maxChars: "maxChars" in patch ? patch.maxChars : current.maxChars,
  });
  for (const [field, key] of Object.entries(VOICE_SETTING_KEYS)) {
    const value = merged[field as keyof VoiceSettings];
    try {
      await repo.setSetting(key, value === null || value === undefined ? "" : value);
    } catch {
      // A process without a writer thread cannot persist; the caller still gets the value.
    }
  }
  return merged;
}
