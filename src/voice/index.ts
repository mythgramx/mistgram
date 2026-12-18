import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { publish } from "../session/bus.ts";
import { createLogger } from "../util/logger.ts";
import type { AgentEvent } from "../session/events.ts";
import {
  deleteVoiceFiles,
  downloadVoice as downloadVoiceFiles,
  downloadedVoices,
  loadVoiceCatalog,
  voiceExists,
  type DownloadedVoice,
  type DownloadProgress,
  type VoiceCatalog,
} from "./catalog.ts";
import { existingEnv, installPiper, probePiper, uninstallPiper, type InstallProgress, type PythonEnv } from "./installer.ts";
import { externalPiperUrl, externalVoiceId, voicePaths } from "./paths.ts";
import { piperServer, type ServerState } from "./server.ts";
import { loadVoiceSettings, saveVoiceSettings, type VoiceSettings } from "./settings.ts";
import { audioFilePath, pruneAudio, speakableText, storeAudio, synthesize } from "./speech.ts";

const log = createLogger("voice");

export interface VoiceStatus {
  installed: boolean;
  installing: boolean;
  phase: string;
  progress: number | null;
  piperVersion: string | null;
  python: string | null;
  pythonVersion: string | null;
  mode: "venv" | "target" | null;
  server: ServerState;
  download: DownloadProgress | null;
  error: string | null;
  log: string[];
  voicesDir: string;
  audioDir: string;
  envDir: string;
  scriptPath: string;
}

export interface SpeechClip {
  id: string;
  mode: "tool" | "reply";
  /** Served copy the chat player streams. */
  url: string;
  /** The file written for the user (tool calls only). */
  path: string | null;
  text: string;
  voice: string;
  durationMs: number;
  sizeBytes: number;
  autoPlay: boolean;
  toolCallId?: string;
}

export interface SpeakInput {
  text: string;
  /** Voice override; defaults to the selected voice, then the first downloaded one. */
  voice?: string | null;
  /** When set, a copy of the WAV is written here with an absolute path. */
  outputDirectory?: string | null;
  /** Clean markdown for narration (reply mode) instead of speaking the text verbatim. */
  fromMarkdown?: boolean;
  maxChars?: number;
  /** Cancels the synthesis when the session is aborted. */
  signal?: AbortSignal;
}

class VoiceManager {
  private installing: Promise<void> | null = null;
  private installProgress: InstallProgress = { phase: "Not installed", progress: null };
  private installLog: string[] = [];
  private installError: string | null = null;
  private downloadProgress: DownloadProgress | null = null;
  private env: PythonEnv | null = null;
  private probe: { at: number; installed: boolean; version: string | null; pythonVersion: string | null; error: string | null } | null =
    null;
  private lastPublish = 0;

  // ---- lifecycle -------------------------------------------------------

  async init(): Promise<void> {
    pruneAudio();
    const env = await existingEnv().catch(() => null);
    this.env = env;
    if (!env) {
      this.installProgress = { phase: "Not installed", progress: null };
      return;
    }
    const probe = await probePiper(env).catch(() => ({ ok: false, version: null, error: "probe failed" }));
    this.probe = {
      at: Date.now(),
      installed: probe.ok,
      version: probe.version,
      pythonVersion: null,
      error: probe.error,
    };
    this.installProgress = probe.ok
      ? { phase: `Installed · piper-tts ${probe.version ?? ""}`.trim(), progress: 1 }
      : { phase: "Environment is broken", progress: null };
    if (probe.ok) {
      const settings = await loadVoiceSettings();
      // Persist the effective voice once, so a later download cannot silently take the selection.
      if (!settings.voice) {
        const first = downloadedVoices()[0]?.id ?? null;
        if (first) settings.voice = (await saveVoiceSettings({ voice: first })).voice;
      }
      if (externalPiperUrl()) return;
      void piperServer
        .start(settings.port, settings.voice)
        .then(() => this.emitChange(true))
        .catch((err) => log.warn(`piper server did not start at boot: ${(err as Error).message}`));
    }
  }

  async shutdown(): Promise<void> {
    await piperServer.stop().catch(() => {});
  }

  private emitChange(force = false) {
    const now = Date.now();
    if (!force && now - this.lastPublish < 400) return;
    this.lastPublish = now;
    publish({ type: "voice" });
  }

  /** Installed = the environment exists and `piper_tts` imports. Cached for a few seconds. */
  async isInstalled(): Promise<boolean> {
    if (externalPiperUrl()) return true;
    // A positive probe is stable, so it is cached longer than a negative one.
    const ttl = this.probe?.installed ? 60_000 : 15_000;
    if (this.probe && Date.now() - this.probe.at < ttl) return this.probe.installed;
    const env = this.env ?? (await existingEnv().catch(() => null));
    this.env = env;
    if (!env) {
      this.probe = { at: Date.now(), installed: false, version: null, pythonVersion: null, error: null };
      return false;
    }
    const probe = await probePiper(env).catch(() => ({ ok: false, version: null, error: "probe failed" }));
    this.probe = {
      at: Date.now(),
      installed: probe.ok,
      version: probe.version,
      pythonVersion: null,
      error: probe.error,
    };
    return probe.ok;
  }

  // ---- views -----------------------------------------------------------

  async status(): Promise<VoiceStatus> {
    const installed = await this.isInstalled();
    return {
      installed,
      installing: Boolean(this.installing),
      phase: this.installProgress.phase,
      progress: this.installProgress.progress,
      piperVersion: this.probe?.version ?? null,
      python: this.env?.python ?? null,
      pythonVersion: this.probe?.pythonVersion ?? null,
      mode: this.env?.mode ?? null,
      server: piperServer.current,
      download: this.downloadProgress,
      error: this.installError ?? this.probe?.error ?? piperServer.current.error,
      log: [...this.installLog.slice(-120), ...piperServer.logTail.slice(-60)],
      voicesDir: voicePaths.voices,
      audioDir: voicePaths.audio,
      envDir: this.env?.installDir ?? voicePaths.env,
      scriptPath: voicePaths.script,
    };
  }

  async voices(): Promise<DownloadedVoice[]> {
    return downloadedVoices();
  }

  async catalog(force = false): Promise<VoiceCatalog> {
    return loadVoiceCatalog(force);
  }

  async view() {
    const [status, settings, voices, catalog] = await Promise.all([
      this.status(),
      loadVoiceSettings(),
      this.voices(),
      this.catalog(),
    ]);
    return {
      status,
      // The UI must show the voice that will actually be used, not a stale or empty selection.
      settings: { ...settings, voice: this.resolveVoice(null, settings) },
      voices,
      catalog: {
        entries: catalog.entries,
        fetchedAt: catalog.fetchedAt,
        source: catalog.source,
        error: catalog.error,
      },
    };
  }

  // ---- install ---------------------------------------------------------

  install(): { started: boolean; alreadyRunning: boolean } {
    if (this.installing) return { started: false, alreadyRunning: true };
    this.installError = null;
    this.installLog = [];
    this.installProgress = { phase: "Starting", progress: 0.02 };
    this.installing = (async () => {
      try {
        const result = await installPiper((progress) => {
          this.installProgress = { phase: progress.phase, progress: progress.progress };
          if (progress.line) {
            this.installLog.push(progress.line);
            if (this.installLog.length > 400) this.installLog.shift();
          }
          this.emitChange();
        });
        this.env = result.env;
        this.probe = {
          at: Date.now(),
          installed: true,
          version: result.version,
          pythonVersion: null,
          error: null,
        };
        this.installProgress = { phase: `Installed · piper-tts ${result.version}`, progress: 1 };
        const settings = await loadVoiceSettings();
        await piperServer.start(settings.port, settings.voice).catch((err) => {
          this.installError = (err as Error).message;
          log.warn(`server start after install failed: ${(err as Error).message}`);
        });
      } catch (err) {
        this.installError = (err as Error).message;
        this.installProgress = { phase: "Install failed", progress: null };
        this.installLog.push(this.installError);
        log.error(`piper install failed: ${this.installError}`);
      } finally {
        this.installing = null;
        this.emitChange(true);
      }
    })();
    return { started: true, alreadyRunning: false };
  }

  async uninstall(): Promise<void> {
    await piperServer.stop().catch(() => {});
    await uninstallPiper();
    this.env = null;
    this.probe = { at: Date.now(), installed: false, version: null, pythonVersion: null, error: null };
    this.installProgress = { phase: "Not installed", progress: null };
    this.installError = null;
    this.installLog = [];
    this.emitChange(true);
  }

  // ---- server ----------------------------------------------------------

  async startServer(): Promise<ServerState> {
    if (!(await this.isInstalled())) {
      throw new Error("Piper TTS is not installed. Install it first.");
    }
    const settings = await loadVoiceSettings();
    const state = await piperServer.start(settings.port, settings.voice);
    this.emitChange(true);
    return state;
  }

  async stopServer(): Promise<void> {
    await piperServer.stop();
    this.emitChange(true);
  }

  async restartServer(): Promise<ServerState> {
    const settings = await loadVoiceSettings();
    const state = await piperServer.restart(settings.port, settings.voice);
    this.emitChange(true);
    return state;
  }

  // ---- voices ----------------------------------------------------------

  async downloadVoice(id: string): Promise<DownloadedVoice> {
    if (this.downloadProgress?.status === "running") {
      throw new Error(`A voice download is already running (${this.downloadProgress.voice}).`);
    }
    const catalog = await loadVoiceCatalog();
    const entry = catalog.entries.find((item) => item.id === id);
    if (!entry) {
      throw new Error(`Voice “${id}” is not in the Piper catalogue. Refresh the catalogue and try again.`);
    }
    this.downloadProgress = { voice: id, status: "running", received: 0, total: entry.sizeBytes, error: null };
    this.emitChange(true);
    try {
      const voice = await downloadVoiceFiles(entry, (progress) => {
        this.downloadProgress = progress;
        this.emitChange();
      });
      const settings = await loadVoiceSettings();
      if (!settings.voice) await saveVoiceSettings({ voice: voice.id });
      this.emitChange(true);
      return voice;
    } catch (err) {
      this.emitChange(true);
      throw err;
    }
  }

  async deleteVoice(id: string): Promise<{ deleted: boolean; voices: DownloadedVoice[]; settings: VoiceSettings }> {
    const deleted = deleteVoiceFiles(id);
    const settings = await loadVoiceSettings();
    let next = settings;
    if (settings.voice === id) {
      const remaining = downloadedVoices();
      next = await saveVoiceSettings({ voice: remaining[0]?.id ?? null });
    }
    this.emitChange(true);
    return { deleted, voices: downloadedVoices(), settings: next };
  }

  async updateSettings(patch: Record<string, unknown>): Promise<VoiceSettings> {
    const before = await loadVoiceSettings();
    const next = await saveVoiceSettings(patch);
    if (next.port !== before.port && piperServer.current.running) {
      // The port only takes effect on the next start; restart so the UI and the server agree.
      await piperServer.restart(next.port, next.voice).catch((err) => {
        this.installError = (err as Error).message;
      });
    }
    this.emitChange(true);
    return next;
  }

  // ---- speech ----------------------------------------------------------

  /** Resolve the voice a request should use: explicit → selected → first downloaded. */
  private resolveVoice(explicit: string | null | undefined, settings: VoiceSettings): string | null {
    const candidates = [explicit, externalVoiceId(), settings.voice, downloadedVoices()[0]?.id ?? null];
    for (const candidate of candidates) {
      if (candidate && voiceExists(candidate)) return candidate;
    }
    return candidates.find((candidate): candidate is string => Boolean(candidate)) ?? null;
  }

  /**
   * Synthesize text and keep a served copy. The caller decides whether to write a user-facing file
   * (the `generate_speech` tool) or only stream it (the automatic reply narration).
   */
  async speak(input: SpeakInput): Promise<SpeechClip> {
    if (!(await this.isInstalled())) {
      throw new Error(
        "Piper TTS is not installed. Open Settings → Voice, install Piper and download a voice, then try again.",
      );
    }
    const settings = await loadVoiceSettings();
    const text = input.fromMarkdown
      ? speakableText(input.text, input.maxChars ?? settings.maxChars)
      : input.text.trim();
    if (!text) throw new Error("There is nothing to speak: the text is empty.");
    if (text.length > 20_000) throw new Error("That text is too long to speak in one request (limit 20,000 characters).");

    const voice = this.resolveVoice(input.voice, settings);
    if (!voice) {
      throw new Error("No Piper voice is downloaded. Download one in Settings → Voice.");
    }

    const baseUrl = await piperServer.ensure(settings.port, voice);
    const result = await synthesize({ baseUrl, text, voice, settings, signal: input.signal });
    const stored = storeAudio(result.buffer);
    pruneAudio();

    let userPath: string | null = null;
    if (input.outputDirectory) {
      const dir = input.outputDirectory;
      mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
      const fileName = `speech-${stamp}-${randomBytes(2).toString("hex")}.wav`;
      userPath = join(dir, fileName);
      writeFileSync(userPath, result.buffer);
      if (!existsSync(userPath)) throw new Error(`Could not write ${userPath}.`);
    }

    return {
      id: stored.id,
      mode: "tool",
      url: `/api/voice/audio/${stored.fileName}`,
      path: userPath,
      text: text.slice(0, 400),
      voice,
      durationMs: stored.durationMs,
      sizeBytes: stored.sizeBytes,
      // One switch governs autoplay for both the tool and the automatic narration.
      autoPlay: settings.autoSpeak,
    };
  }

  /**
   * Narrate a finished assistant reply. Silent no-op unless the feature is on, Piper is installed
   * and the cleaned text is long enough to be worth hearing. `autoSpeak` decides only whether the
   * clip starts by itself.
   */
  async speakReply(input: {
    text: string;
    emit: (event: AgentEvent) => void;
    toolCallId?: string;
    signal?: AbortSignal;
  }): Promise<SpeechClip | null> {
    const settings = await loadVoiceSettings();
    if (!settings.enabled) return null;
    const spoken = speakableText(input.text, settings.maxChars);
    if (spoken.length < 40) return null;
    if (!(await this.isInstalled())) return null;

    const clip = await this.speak({
      text: spoken,
      fromMarkdown: false,
      maxChars: settings.maxChars,
      signal: input.signal,
    });
    const autoPlay = settings.autoSpeak;
    const event: SpeechClip = { ...clip, mode: "reply", autoPlay };
    input.emit({
      type: "speech",
      id: event.id,
      mode: "reply",
      url: event.url,
      path: null,
      text: event.text,
      voice: event.voice,
      durationMs: event.durationMs,
      sizeBytes: event.sizeBytes,
      autoPlay,
      ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
    });
    return event;
  }

  /** Synthesize a short sample for the Settings preview button. */
  async preview(input: { text?: string; voice?: string | null }): Promise<SpeechClip> {
    const text =
      input.text?.trim() ||
      "Hi, this is Mistgram. This is how I sound when I read an answer aloud. You can change the voice, the speed and the volume in settings.";
    return this.speak({ text, voice: input.voice ?? null });
  }

  audioPath(fileName: string): string | null {
    return audioFilePath(fileName);
  }
}

export const voiceManager = new VoiceManager();
export { voicePaths } from "./paths.ts";
export { loadVoiceSettings, saveVoiceSettings, DEFAULT_VOICE_SETTINGS } from "./settings.ts";
export type { VoiceSettings } from "./settings.ts";
export type { DownloadedVoice, VoiceCatalogEntry } from "./catalog.ts";
