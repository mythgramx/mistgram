import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AudioLines,
  Check,
  Download,
  Loader2,
  Play,
  RefreshCw,
  RotateCw,
  Square,
  Trash2,
  Volume2,
} from "lucide-react";
import { api, formatBytes } from "../lib/api.ts";
import type { DownloadedVoice, VoiceCatalogEntry, VoiceResponse } from "../lib/types.ts";

const QUALITIES = ["x_low", "low", "medium", "high"] as const;

interface ProsodyForm {
  lengthScale: string;
  volume: string;
  noiseScale: string;
  noiseWScale: string;
  sentenceSilence: string;
  maxChars: string;
  port: string;
  speakerId: string;
}

function formFrom(view: VoiceResponse): ProsodyForm {
  const s = view.settings;
  return {
    lengthScale: String(s.lengthScale),
    volume: String(s.volume),
    noiseScale: String(s.noiseScale),
    noiseWScale: String(s.noiseWScale),
    sentenceSilence: String(s.sentenceSilence),
    maxChars: String(s.maxChars),
    port: String(s.port),
    speakerId: s.speakerId === null ? "" : String(s.speakerId),
  };
}

function languageLabel(entry: VoiceCatalogEntry): string {
  const country = entry.language.countryEnglish;
  const name = entry.language.nameEnglish || entry.language.nameNative || entry.language.code;
  return country && country !== name ? `${name} · ${country}` : name;
}

function voiceLabel(id: string, catalog: VoiceCatalogEntry[]): string {
  const entry = catalog.find((item) => item.id === id);
  if (!entry) return id;
  const speakers = entry.numSpeakers > 1 ? ` · ${entry.numSpeakers} speakers` : "";
  return `${languageLabel(entry)} · ${entry.quality}${speakers}`;
}

/**
 * Settings → Voice: the Piper engine, the spoken-answer switch, the voice library and prosody.
 *
 * The engine is a real local process, so the page polls while it installs or downloads and shows
 * the server log when something fails. Everything else saves immediately; prosody has a Save button
 * because it is edited as a form.
 */
export function VoiceSettingsPanel() {
  const [view, setView] = useState<VoiceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState<ProsodyForm | null>(null);
  const [dirty, setDirty] = useState(false);
  const [query, setQuery] = useState("");
  const [quality, setQuality] = useState("");
  const [language, setLanguage] = useState("");
  const [logOpen, setLogOpen] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const previewAudio = useRef<HTMLAudioElement | null>(null);

  const load = useCallback(
    async (options: { keepForm?: boolean } = {}) => {
      try {
        const next = await api.voice();
        setView(next);
        if (!options.keepForm) {
          setForm(formFrom(next));
          setDirty(false);
        }
        setError(null);
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const status = view?.status;
  const working = Boolean(status?.installing) || status?.download?.status === "running";

  // Installing and downloading both run in the backend; poll while either is active.
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => void load({ keepForm: true }), 1500);
    return () => window.clearInterval(timer);
  }, [working, load]);

  const run = useCallback(
    async (label: string, action: () => Promise<unknown>, done?: string) => {
      setBusy(label);
      setError(null);
      setNotice(null);
      try {
        await action();
        if (done) setNotice(done);
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(null);
        await load({ keepForm: true });
      }
    },
    [load],
  );

  const save = useCallback(
    async (patch: Record<string, unknown>, done?: string) => {
      setSavingSettings(true);
      setError(null);
      try {
        await api.saveVoiceSettings(patch as never);
        if (done) setNotice(done);
        await load({ keepForm: true });
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setSavingSettings(false);
      }
    },
    [load],
  );

  const saveProsody = useCallback(async () => {
    if (!form) return;
    setSavingSettings(true);
    setError(null);
    try {
      await api.saveVoiceSettings({
        lengthScale: Number(form.lengthScale),
        volume: Number(form.volume),
        noiseScale: Number(form.noiseScale),
        noiseWScale: Number(form.noiseWScale),
        sentenceSilence: Number(form.sentenceSilence),
        maxChars: Number(form.maxChars),
        port: Number(form.port),
        speakerId: form.speakerId === "" ? null : Number(form.speakerId),
      });
      setDirty(false);
      setNotice("Voice settings saved.");
      await load({ keepForm: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingSettings(false);
    }
  }, [form, load]);

  const preview = useCallback(async () => {
    setBusy("preview");
    setError(null);
    try {
      const clip = await api.previewVoice({ voice: view?.settings.voice ?? undefined });
      previewAudio.current?.pause();
      const audio = new Audio(clip.url);
      previewAudio.current = audio;
      await audio.play().catch(() => undefined);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }, [view?.settings.voice]);

  const catalog = view?.catalog.entries ?? [];
  const downloaded = view?.voices ?? [];
  const downloadedIds = useMemo(() => new Set(downloaded.map((voice) => voice.id)), [downloaded]);
  const languages = useMemo(() => {
    const seen = new Map<string, string>();
    for (const entry of catalog) {
      const code = entry.language.code || entry.language.family;
      if (code && !seen.has(code)) seen.set(code, languageLabel(entry));
    }
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [catalog]);

  const available = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return catalog.filter((entry) => {
      if (downloadedIds.has(entry.id)) return false;
      if (quality && entry.quality !== quality) return false;
      if (language && entry.language.code !== language && entry.language.family !== language) return false;
      if (!needle) return true;
      return (
        entry.id.toLowerCase().includes(needle) ||
        entry.name.toLowerCase().includes(needle) ||
        entry.language.nameEnglish.toLowerCase().includes(needle) ||
        entry.language.countryEnglish.toLowerCase().includes(needle)
      );
    });
  }, [catalog, downloadedIds, language, quality, query]);

  const selectedSpeakers = useMemo(() => {
    if (!view?.settings.voice) return [];
    return downloaded.find((voice) => voice.id === view.settings.voice)?.speakers ?? [];
  }, [downloaded, view?.settings.voice]);

  if (loading) return <div className="hint">Loading voice settings…</div>;
  if (!view || !form) {
    return <div className="hint">{error ?? "Voice settings are unavailable."}</div>;
  }

  const settings = view.settings;
  const server = view.status.server;

  return (
    <>
      <div className="settings-page-head">
        <div>
          <h2>Voice</h2>
          <p>
            Mistgram speaks with <strong>Piper</strong>, an open-source neural text-to-speech engine that runs on this
            machine. Nothing is sent to a cloud service.
          </p>
        </div>
        <button className="btn" onClick={() => void load()} disabled={Boolean(busy)}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      <div className="settings-summary">
        <div className="settings-summary-item">
          <span>Engine</span>
          <strong>{view.status.installed ? `piper-tts ${view.status.piperVersion ?? ""}`.trim() : "Not installed"}</strong>
        </div>
        <div className="settings-summary-item">
          <span>Server</span>
          <strong>
            {server.running ? `running · :${server.port}` : view.status.installing ? "installing…" : "stopped"}
          </strong>
        </div>
        <div className="settings-summary-item">
          <span>Spoken answers</span>
          <strong>
            {settings.enabled ? (settings.autoSpeak ? "on · play automatically" : "on · play manually") : "off"}
            {` · ${downloaded.length} ${downloaded.length === 1 ? "voice" : "voices"}`}
          </strong>
        </div>
      </div>

      {error && <div className="error-box voice-error">{error}</div>}
      {notice && <div className="voice-notice">{notice}</div>}

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h3>Piper engine</h3>
            <p>
              Installed into <code>{view.status.envDir}</code> — never system-wide. The first install downloads about 35
              MB of Python packages and needs network access.
            </p>
          </div>
          <span className={`badge ${view.status.installed ? (server.running ? "ok" : "warn") : "warn"}`}>
            {view.status.installed ? (server.running ? "ready" : "stopped") : "missing"}
          </span>
        </div>
        <div className="settings-card-body">
          {view.status.installing ? (
            <div className="voice-progress">
              <div className="voice-progress-head">
                <Loader2 size={14} className="spin" />
                <span>{view.status.phase}</span>
                {view.status.progress !== null && <span>{Math.round(view.status.progress * 100)}%</span>}
              </div>
              <div className="voice-progress-track">
                <div className="voice-progress-bar" style={{ width: `${Math.round((view.status.progress ?? 0.1) * 100)}%` }} />
              </div>
              <div className="hint">Installing takes a minute or two. You can leave this page; it keeps going.</div>
            </div>
          ) : (
            <div className="voice-status-row">
              <span className={`voice-dot${view.status.installed ? " ok" : ""}`} />
              <div>
                <strong>{view.status.installed ? "piper-tts is installed" : "Piper is not installed"}</strong>
                <div className="hint">
                  {view.status.installed
                    ? `${view.status.mode === "venv" ? "Virtual environment" : "pip --target folder"} · ${view.status.python ?? ""}`
                    : "Install it once to enable spoken answers and the generate_speech tool."}
                </div>
              </div>
            </div>
          )}

          <div className="voice-actions">
            {!view.status.installed ? (
              <button
                className="btn primary"
                onClick={() => void run("install", () => api.installVoice(), "Installation started.")}
                disabled={Boolean(busy) || view.status.installing}
              >
                {busy === "install" ? <Loader2 size={14} className="spin" /> : <Download size={14} />} Install Piper
              </button>
            ) : (
              <>
                {server.running ? (
                  <button
                    className="btn"
                    onClick={() => void run("stop", () => api.stopVoiceServer(), "Server stopped.")}
                    disabled={Boolean(busy)}
                  >
                    <Square size={13} /> Stop server
                  </button>
                ) : (
                  <button
                    className="btn primary"
                    onClick={() => void run("start", () => api.startVoiceServer(), "Server started.")}
                    disabled={Boolean(busy)}
                  >
                    <Play size={13} /> Start server
                  </button>
                )}
                <button
                  className="btn"
                  onClick={() => void run("restart", () => api.restartVoiceServer(), "Server restarted.")}
                  disabled={Boolean(busy)}
                >
                  <RotateCw size={13} /> Restart
                </button>
                <button
                  className="btn"
                  onClick={() => void run("install", () => api.installVoice(), "Reinstalling Piper.")}
                  disabled={Boolean(busy) || view.status.installing}
                >
                  Reinstall
                </button>
                <button
                  className="btn danger"
                  onClick={() => {
                    if (!window.confirm("Remove the Piper environment? Downloaded voices are kept.")) return;
                    void run("uninstall", () => api.uninstallVoice(), "Piper removed.");
                  }}
                  disabled={Boolean(busy)}
                >
                  <Trash2 size={13} /> Uninstall
                </button>
              </>
            )}
            <button className="btn" onClick={() => setLogOpen((value) => !value)}>
              {logOpen ? "Hide log" : "Show log"}
            </button>
          </div>

          {server.error && !view.status.installing && <div className="hint voice-hint-error">{server.error}</div>}

          {logOpen && (
            <pre className="voice-log">{view.status.log.slice(-60).join("\n") || "No output yet."}</pre>
          )}
        </div>
      </section>

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h3>Spoken answers</h3>
            <p>
              Every finished answer is turned into audio and shown at the end of the turn. The audio is generated on this
              machine and deleted after a week.
            </p>
          </div>
          <span className={`badge ${settings.enabled ? "ok" : "warn"}`}>{settings.enabled ? "on" : "off"}</span>
        </div>
        <div className="settings-card-body">
          <label className="context-toggle">
            <input
              type="checkbox"
              checked={settings.enabled}
              disabled={savingSettings || !view.status.installed}
              onChange={(event) => void save({ enabled: event.target.checked })}
            />
            <span>
              <strong>Read answers aloud</strong>
              <span>Generate a spoken copy of each reply and attach it to the turn.</span>
            </span>
          </label>
          <label className="context-toggle">
            <input
              type="checkbox"
              checked={settings.autoSpeak}
              disabled={savingSettings || !settings.enabled || !view.status.installed}
              onChange={(event) => void save({ autoSpeak: event.target.checked })}
            />
            <span>
              <strong>Play automatically</strong>
              <span>Start the audio as soon as it is ready. Turn this off to keep the player silent until you press play.</span>
            </span>
          </label>
          <div className="voice-actions">
            <button className="btn" onClick={() => void preview()} disabled={Boolean(busy) || !settings.voice}>
              {busy === "preview" ? <Loader2 size={14} className="spin" /> : <Volume2 size={14} />} Test voice
            </button>
            <span className="hint">
              {settings.voice ? `Using ${settings.voice}` : "Download a voice below to hear a sample."}
            </span>
          </div>
        </div>
      </section>

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h3>Voice</h3>
            <p>Voices are downloaded once and stored in <code>{view.status.voicesDir}</code>.</p>
          </div>
          <span className="badge">{downloaded.length}</span>
        </div>
        <div className="settings-card-body">
          {downloaded.length === 0 ? (
            <div className="hint">No voice yet. Pick one from the catalogue below — a low-quality voice is small and fast.</div>
          ) : (
            <div className="voice-list">
              {downloaded.map((voice: DownloadedVoice) => {
                const active = settings.voice === voice.id;
                return (
                  <div className={`voice-row${active ? " active" : ""}`} key={voice.id}>
                    <button
                      type="button"
                      className="voice-row-main"
                      onClick={() => void save({ voice: voice.id }, `Voice set to ${voice.id}.`)}
                      disabled={savingSettings}
                    >
                      <span className={`voice-radio${active ? " checked" : ""}`} aria-hidden="true">
                        {active && <Check size={11} />}
                      </span>
                      <span className="voice-row-text">
                        <strong>{voice.id}</strong>
                        <span className="hint">
                          {voiceLabel(voice.id, catalog)} · {voice.sampleRate || "?"} Hz · {formatBytes(voice.sizeBytes)}
                        </span>
                      </span>
                    </button>
                    <button
                      className="icon-btn"
                      title="Delete this voice"
                      aria-label={`Delete ${voice.id}`}
                      disabled={Boolean(busy)}
                      onClick={() => {
                        if (!window.confirm(`Delete ${voice.id}? The files are removed from disk.`)) return;
                        void run("delete", () => api.deleteVoice(voice.id), `Deleted ${voice.id}.`);
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {view.status.download && view.status.download.status !== "done" && (
            <div className="voice-progress">
              <div className="voice-progress-head">
                <Loader2 size={14} className="spin" />
                <span>Downloading {view.status.download.voice}</span>
                <span>
                  {formatBytes(view.status.download.received)}
                  {view.status.download.total ? ` / ${formatBytes(view.status.download.total)}` : ""}
                </span>
              </div>
              <div className="voice-progress-track">
                <div
                  className="voice-progress-bar"
                  style={{
                    width: `${
                      view.status.download.total
                        ? Math.min(100, Math.round((view.status.download.received / view.status.download.total) * 100))
                        : 15
                    }%`,
                  }}
                />
              </div>
              {view.status.download.error && <div className="hint voice-hint-error">{view.status.download.error}</div>}
            </div>
          )}

          <div className="voice-catalog-head">
            <h4>Voice catalogue</h4>
            <span className="hint">
              {available.length} available
              {view.catalog.source === "cache" ? " · cached list" : ""}
            </span>
          </div>
          <div className="voice-filters">
            <input
              className="voice-search"
              placeholder="Search language, country or voice name…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Search the voice catalogue"
            />
            <select value={language} onChange={(event) => setLanguage(event.target.value)} aria-label="Language">
              <option value="">All languages</option>
              {languages.map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
            <select value={quality} onChange={(event) => setQuality(event.target.value)} aria-label="Quality">
              <option value="">Any quality</option>
              {QUALITIES.map((value) => (
                <option key={value} value={value}>
                  {value.replace("_", "-")}
                </option>
              ))}
            </select>
          </div>
          <div className="voice-catalog">
            {available.slice(0, 80).map((entry) => (
              <div className="voice-catalog-row" key={entry.id}>
                <span className="voice-catalog-text">
                  <strong>{entry.id}</strong>
                  <span className="hint">
                    {languageLabel(entry)} · {entry.quality}
                    {entry.numSpeakers > 1 ? ` · ${entry.numSpeakers} speakers` : ""} · {formatBytes(entry.sizeBytes)}
                  </span>
                </span>
                <button
                  className="btn"
                  disabled={Boolean(busy) || working}
                  onClick={() => void run("download", () => api.downloadVoice(entry.id), `Downloaded ${entry.id}.`)}
                >
                  <Download size={13} /> Download
                </button>
              </div>
            ))}
            {available.length === 0 && <div className="hint">No voice matches these filters.</div>}
          </div>
          {view.catalog.error && <div className="hint voice-hint-error">Catalogue: {view.catalog.error}</div>}
        </div>
      </section>

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h3>Delivery</h3>
            <p>Applies to the automatic narration and to the generate_speech tool.</p>
          </div>
          {dirty && <span className="badge warn">unsaved</span>}
        </div>
        <div className="settings-card-body">
          <div className="voice-sliders">
            <label className="voice-slider">
              <span>
                Speed <em>{Number(form.lengthScale).toFixed(2)}×</em>
              </span>
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.05}
                value={form.lengthScale}
                onChange={(event) => {
                  setForm({ ...form, lengthScale: event.target.value });
                  setDirty(true);
                }}
              />
              <span className="hint">Below 1 is faster, above 1 is slower.</span>
            </label>
            <label className="voice-slider">
              <span>
                Volume <em>{Number(form.volume).toFixed(2)}</em>
              </span>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={form.volume}
                onChange={(event) => {
                  setForm({ ...form, volume: event.target.value });
                  setDirty(true);
                }}
              />
              <span className="hint">Keep 1.0 for the voice's natural level.</span>
            </label>
            <label className="voice-slider">
              <span>
                Expression <em>{Number(form.noiseScale).toFixed(2)}</em>
              </span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={form.noiseScale}
                onChange={(event) => {
                  setForm({ ...form, noiseScale: event.target.value });
                  setDirty(true);
                }}
              />
              <span className="hint">Variation in tone. Higher is livelier, lower is steadier.</span>
            </label>
            <label className="voice-slider">
              <span>
                Pause between sentences <em>{Number(form.sentenceSilence).toFixed(2)}s</em>
              </span>
              <input
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={form.sentenceSilence}
                onChange={(event) => {
                  setForm({ ...form, sentenceSilence: event.target.value });
                  setDirty(true);
                }}
              />
              <span className="hint">A short pause reads better than none.</span>
            </label>
          </div>

          <div className="settings-form-grid">
            {selectedSpeakers.length > 1 && (
              <div className="field">
                <label htmlFor="voice-speaker">Speaker</label>
                <select
                  id="voice-speaker"
                  value={form.speakerId}
                  onChange={(event) => {
                    setForm({ ...form, speakerId: event.target.value });
                    setDirty(true);
                  }}
                >
                  <option value="">Voice default</option>
                  {selectedSpeakers.map((speaker) => (
                    <option key={speaker.id} value={speaker.id}>
                      {speaker.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="field">
              <label htmlFor="voice-max-chars">Longest narrated reply (characters)</label>
              <input
                id="voice-max-chars"
                type="number"
                min={200}
                max={20000}
                step={100}
                value={form.maxChars}
                onChange={(event) => {
                  setForm({ ...form, maxChars: event.target.value });
                  setDirty(true);
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="voice-port">Local server port</label>
              <input
                id="voice-port"
                type="number"
                min={1024}
                max={65535}
                step={1}
                value={form.port}
                onChange={(event) => {
                  setForm({ ...form, port: event.target.value });
                  setDirty(true);
                }}
              />
            </div>
          </div>

          <div className="voice-actions">
            <button className="btn primary" onClick={() => void saveProsody()} disabled={!dirty || savingSettings}>
              {savingSettings ? <Loader2 size={14} className="spin" /> : <AudioLines size={14} />} Save voice settings
            </button>
            <button
              className="btn"
              disabled={!dirty}
              onClick={() => {
                setForm(formFrom(view));
                setDirty(false);
              }}
            >
              Reset
            </button>
          </div>
        </div>
      </section>
    </>
  );
}
