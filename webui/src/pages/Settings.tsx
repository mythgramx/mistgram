import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, formatPrice, formatTokens } from "../lib/api.ts";
import { McpIcon } from "../components/McpIcon.tsx";
import type {
  AcpOverview,
  ConnectorsResponse,
  ContextMethod,
  ExportPayload,
  McpResponse,
  ModelInfo,
  ProviderSummary,
  ScrapeProvider,
  SearchConfigView,
  SearchProvider,
  Settings,
} from "../lib/types.ts";
import {
  ArrowLeft,
  BookOpen,
  Bot,
  Brain,
  Cable,
  Check,
  ChevronRight,
  Database,
  ExternalLink,
  FileJson,
  Gauge,
  Info,
  Layers,
  Loader2,
  Copy,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  Volume2,
  Upload,
  X,
} from "lucide-react";
import { AcpAgentsSettings } from "../components/AcpAgentsSettings.tsx";
import { VoiceSettingsPanel } from "../components/VoiceSettings.tsx";
import { WorkspacePicker } from "../components/WorkspacePicker.tsx";
import { copyText } from "../lib/clipboard.ts";
import { ProviderLink, providerDomain } from "../components/ProviderLogo.tsx";
import {
  hasSidebarWidth,
  readSidebarWidth,
  resetSidebarWidths,
  SIDEBAR_WIDTH_DEFAULTS,
  SIDEBAR_WIDTH_KEYS,
} from "../lib/useResizable.ts";

interface Props {
  onChanged: () => void;
}

const REASONING_PRESETS = ["default", "low", "medium", "high", "max"];

const SEARCH_PROVIDER_OPTIONS: { id: SearchProvider; label: string; badge: string; description: string }[] = [
  {
    id: "duckduckgo",
    label: "DuckDuckGo",
    badge: "No key needed",
    description: "Keyless search of the public web. Bing answers automatically when DuckDuckGo blocks automated traffic.",
  },
  {
    id: "tavily",
    label: "Tavily",
    badge: "API key",
    description: "Search API built for agents. Returns cleaned snippets and image results.",
  },
  {
    id: "exa",
    label: "Exa",
    badge: "API key",
    description: "Neural web search. Image queries fall back to DuckDuckGo.",
  },
  {
    id: "serpapi",
    label: "SerpAPI",
    badge: "API key",
    description: "Google results, including image results, through SerpAPI.",
  },
];

const SEARCH_KEY_FIELDS: Record<string, { provider: string; label: string; placeholder: string }> = {
  search_tavily_key: { provider: "Tavily", label: "Tavily API key", placeholder: "tvly-…" },
  search_exa_key: { provider: "Exa", label: "Exa API key", placeholder: "Paste your Exa key" },
  search_serpapi_key: { provider: "SerpAPI", label: "SerpAPI key", placeholder: "Paste your SerpAPI key" },
  scrape_firecrawl_key: { provider: "Firecrawl", label: "Firecrawl API key", placeholder: "fc-…" },
  search_github_token: { provider: "GitHub", label: "GitHub token", placeholder: "ghp_… (optional)" },
};

const SEARCH_PROVIDER_CREDENTIALS: Partial<
  Record<SearchProvider, { setting: string; key: keyof SearchConfigView["keys"] }>
> = {
  tavily: { setting: "search_tavily_key", key: "tavily" },
  exa: { setting: "search_exa_key", key: "exa" },
  serpapi: { setting: "search_serpapi_key", key: "serpapi" },
};

const SCRAPE_PROVIDER_OPTIONS: { id: ScrapeProvider; label: string; badge: string; description: string }[] = [
  {
    id: "builtin",
    label: "Built-in scraper",
    badge: "No key needed",
    description: "Runs on this machine. Extracts Markdown, text, links and images from a page or a small crawl.",
  },
  {
    id: "firecrawl",
    label: "Firecrawl",
    badge: "API key",
    description: "Hosted scraping and crawling for JavaScript-heavy sites. Needs a Firecrawl API key.",
  },
];

const CONTEXT_METHOD_OPTIONS: { id: ContextMethod; label: string; description: string }[] = [
  {
    id: "compaction",
    label: "Compaction",
    description: "Summarize older turns with a dedicated agent. The default for long tasks.",
  },
  {
    id: "sliding",
    label: "Sliding window",
    description: "Drop the oldest turns on the threshold. No extra model call.",
  },
  {
    id: "off",
    label: "Off",
    description: "Never trim context. Long chats may hit the provider limit.",
  },
];

interface HeaderPair {
  key: string;
  value: string;
}

function headersToPairs(headers: Record<string, string> | null | undefined): HeaderPair[] {
  return headers ? Object.entries(headers).map(([key, value]) => ({ key, value })) : [];
}

function pairsToHeaders(pairs: HeaderPair[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of pairs) if (pair.key.trim()) out[pair.key.trim()] = pair.value;
  return out;
}

/** Parse "128k", "1m", "200000" into a token count. */
function parseContextLimit(input: string): number | null {
  const value = input.trim().toLowerCase();
  if (!value) return null;
  const match = value.match(/^([\d.]+)\s*([km])?$/);
  if (!match) return null;
  const n = Number(match[1]);
  if (!Number.isFinite(n)) return null;
  const unit = match[2];
  if (unit === "k") return Math.round(n * 1_000);
  if (unit === "m") return Math.round(n * 1_000_000);
  return Math.round(n);
}

const TEMPERATURE_PRESETS = [
  { label: "Precise", value: "0.2" },
  { label: "Balanced", value: "0.7" },
  { label: "Creative", value: "1" },
];

function HeaderEditor({ pairs, onChange }: { pairs: HeaderPair[]; onChange: (pairs: HeaderPair[]) => void }) {
  const update = (index: number, patch: Partial<HeaderPair>) =>
    onChange(pairs.map((pair, i) => (i === index ? { ...pair, ...patch } : pair)));
  return (
    <div className="stack">
      {pairs.map((pair, index) => (
        <div className="header-pair" key={index}>
          <div className="field">
            <input
              value={pair.key}
              placeholder="Header name"
              onChange={(e) => update(index, { key: e.target.value })}
            />
          </div>
          <div className="field">
            <input
              value={pair.value}
              placeholder="Header value"
              onChange={(e) => update(index, { value: e.target.value })}
            />
          </div>
          <button
            className="icon-btn"
            title="Remove header"
            onClick={() => onChange(pairs.filter((_, i) => i !== index))}
          >
            <X size={15} />
          </button>
        </div>
      ))}
      <button className="btn" onClick={() => onChange([...pairs, { key: "", value: "" }])}>
        <Plus size={15} /> Add header
      </button>
    </div>
  );
}

function ReasoningEditor({
  enabled,
  effort,
  onToggle,
  onEffort,
}: {
  enabled: boolean;
  effort: string;
  onToggle: (enabled: boolean) => void;
  onEffort: (effort: string) => void;
}) {
  const isPreset = REASONING_PRESETS.includes(effort);
  return (
    <div className="stack">
      <label className="check-row">
        <input type="checkbox" checked={enabled} onChange={(e) => onToggle(e.target.checked)} />
        <span>Enable Reasoning Effort</span>
      </label>
      {enabled && (
        <div className="row">
          <div className="field" style={{ maxWidth: 200 }}>
            <label>Reasoning effort</label>
            <select value={isPreset ? effort : "custom"} onChange={(e) => onEffort(e.target.value === "custom" ? "" : e.target.value)}>
              {REASONING_PRESETS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
              <option value="custom">custom</option>
            </select>
          </div>
          {!isPreset && (
            <div className="field" style={{ maxWidth: 220 }}>
              <label>Custom value</label>
              <input value={effort} placeholder="e.g. minimal" onChange={(e) => onEffort(e.target.value)} />
            </div>
          )}
        </div>
      )}
      <div className="hint">
        Sent as <code>reasoning_effort</code> on every request to this provider. “default” inherits the global
        setting; when both are default, the field is omitted.
      </div>
    </div>
  );
}

function ModelRow({
  model,
  selected,
  onSelect,
  providerId,
  onOverridden,
  onProvidersChanged,
}: {
  model: ModelInfo;
  selected: boolean;
  onSelect: () => void;
  providerId: string;
  onOverridden: (models: ModelInfo[]) => void;
  onProvidersChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [pendingSelect, setPendingSelect] = useState(false);
  const [context, setContext] = useState(model.contextWindow ? String(model.contextWindow) : "");
  const [output, setOutput] = useState(model.maxOutput ? String(model.maxOutput) : "");
  const [vision, setVision] = useState(model.vision === null ? "" : model.vision ? "yes" : "no");
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const missingVision = model.vision == null;
  const incomplete = model.contextWindow == null || model.maxOutput == null || missingVision;

  const toggleEditing = () => {
    if (editing) setPendingSelect(false);
    setEditing(!editing);
    setEditError(null);
  };

  const openForMetadata = () => {
    setEditing(true);
    setPendingSelect(true);
    setEditError(null);
  };

  const save = async () => {
    const contextValue = parseContextLimit(context);
    if (!contextValue) {
      setEditError("Context limit is required (e.g. 128k or 1m).");
      return;
    }
    const outputValue = parseContextLimit(output);
    if (!outputValue) {
      setEditError("Output limit is required (e.g. 8k).");
      return;
    }
    if (vision !== "yes" && vision !== "no") {
      setEditError("Vision support is required. Choose Yes or No.");
      return;
    }
    setSaving(true);
    setEditError(null);
    try {
      const res = await api.overrideModel(providerId, {
        modelId: model.id,
        contextWindow: contextValue,
        maxOutput: outputValue,
        vision: vision === "yes",
      });
      onOverridden(res.models);
      onProvidersChanged();
      setEditing(false);
      if (pendingSelect) {
        setPendingSelect(false);
        onSelect();
      }
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(`Remove manually added model “${model.id}”?`)) return;
    try {
      const res = await api.deleteModel(providerId, model.id);
      onOverridden(res.models);
      onProvidersChanged();
    } catch (err) {
      setEditError((err as Error).message);
      setEditing(true);
    }
  };

  return (
    <>
      <div
        className={`model-row${selected ? " selected" : ""}${incomplete ? " incomplete" : ""}`}
        title={incomplete ? "Set context limit, output limit, and vision support before selecting this model" : undefined}
        onClick={incomplete ? openForMetadata : onSelect}
      >
        <span className="model-id" title={model.id}>
          {model.name || model.id}
        </span>
        <span className="model-meta">
          {model.source === "manual" ? <span className="badge">manual</span> : null}
          {incomplete ? <span className="badge warn">metadata</span> : null}
          {model.contextWindow ? <span>{formatTokens(model.contextWindow)} ctx</span> : <span style={{ color: "#d8b45a" }}>ctx ?</span>}
          {model.maxOutput ? <span>{formatTokens(model.maxOutput)} out</span> : <span style={{ color: "#d8b45a" }}>out ?</span>}
          {model.vision ? <span>vision</span> : missingVision ? <span style={{ color: "#d8b45a" }}>vision ?</span> : null}
          {model.inputPrice != null ? <span>{formatPrice(model.inputPrice)}/M</span> : null}
        </span>
        <button
          className="icon-btn"
          title="Set context window / output limit / vision manually"
          onClick={(e) => {
            e.stopPropagation();
            toggleEditing();
          }}
        >
          <ChevronRight size={14} className={editing ? "rot90" : ""} />
        </button>
        {model.source === "manual" ? (
          <button
            className="icon-btn"
            title="Remove manually added model"
            onClick={(e) => {
              e.stopPropagation();
              void remove();
            }}
          >
            <Trash2 size={14} />
          </button>
        ) : null}
        {selected && <Check size={15} />}
      </div>
      {editing && (
        <div className="section-body" style={{ borderTop: 0, paddingTop: 4 }} onClick={(e) => e.stopPropagation()}>
          <div className="row">
            <div className="field">
              <label>Context limit (required)</label>
              <input value={context} placeholder="e.g. 128k or 1m" onChange={(e) => setContext(e.target.value)} />
            </div>
            <div className="field">
              <label>Output limit (required)</label>
              <input value={output} placeholder="e.g. 8k" onChange={(e) => setOutput(e.target.value)} />
            </div>
            <div className="field">
              <label>Vision support (required)</label>
              <select value={vision} onChange={(e) => setVision(e.target.value)}>
                <option value="">Select…</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </div>
            <button className="btn primary" disabled={saving} onClick={save}>
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
          <div className="hint">
            All three fields are required before this model can be selected. Use k for thousands and m for millions.
          </div>
          {editError && <div className="error-box">{editError}</div>}
        </div>
      )}
    </>
  );
}

function ProviderCard({
  provider,
  settings,
  onSelectModel,
  onProvidersChanged,
}: {
  provider: ProviderSummary;
  settings: Settings;
  onSelectModel: (providerId: string, modelId: string) => void;
  onProvidersChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl);
  const [modelQuery, setModelQuery] = useState("");
  const [savingKey, setSavingKey] = useState(false);
  const [headers, setHeaders] = useState<HeaderPair[]>(() => headersToPairs(provider.headers));
  const [showHeaders, setShowHeaders] = useState(false);
  const [reasoningEnabled, setReasoningEnabled] = useState(Boolean(provider.reasoningEnabled));
  const [reasoningEffort, setReasoningEffort] = useState(provider.reasoningEffort ?? "default");
  const [manual, setManual] = useState({ id: "", context: "", output: "", vision: "no" });
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  const load = async (refresh: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const res = refresh ? await api.refreshModels(provider.id) : await api.models(provider.id);
      setModels(res.models);
      if (refresh) onProvidersChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const saveConfig = async () => {
    setSavingKey(true);
    try {
      await api.updateProvider(provider.id, {
        apiKey: apiKey.trim() ? apiKey.trim() : undefined,
        baseUrl: baseUrl.trim(),
        headers: pairsToHeaders(headers),
        reasoningEnabled,
        reasoningEffort: reasoningEnabled ? reasoningEffort.trim() || null : null,
      });
      setApiKey("");
      onProvidersChanged();
      await load(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingKey(false);
    }
  };

  const addManualModel = async () => {
    setManualError(null);
    if (!manual.id.trim()) return setManualError("Model ID is required.");
    const contextWindow = parseContextLimit(manual.context);
    if (!contextWindow) return setManualError("Context limit is required (e.g. 128k or 1m).");
    const maxOutput = parseContextLimit(manual.output);
    if (!maxOutput) return setManualError("Output limit is required (e.g. 8k).");
    setManualBusy(true);
    try {
      const res = await api.addModel(provider.id, {
        modelId: manual.id.trim(),
        contextWindow,
        maxOutput,
        vision: manual.vision === "yes",
      });
      setModels(res.models);
      setManual({ id: "", context: "", output: "", vision: "no" });
      onProvidersChanged();
    } catch (err) {
      setManualError((err as Error).message);
    } finally {
      setManualBusy(false);
    }
  };

  const filtered = useMemo(() => {
    const q = modelQuery.toLowerCase().trim();
    if (!q) return models;
    return models.filter((m) => m.id.toLowerCase().includes(q) || (m.name ?? "").toLowerCase().includes(q));
  }, [models, modelQuery]);

  const isSelected = settings.default_provider === provider.id;
  const headerCount = Object.keys(pairsToHeaders(headers)).length;

  const toggleHeaders = () => {
    if (!showHeaders && headers.length === 0) setHeaders([{ key: "", value: "" }]);
    setShowHeaders(!showHeaders);
  };

  return (
    <div className={`section provider-card${open ? " open" : ""}`}>
      <div
        className="section-head provider-head"
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
        role="button"
        tabIndex={0}
        aria-expanded={open}
      >
        <ProviderLink provider={provider} size={32} />
        <div className="provider-head-main">
          <div className="provider-title-row">
            <span className="provider-name">{provider.name}</span>
            {provider.isCustom && <span className="badge">custom</span>}
            {provider.local && <span className="badge">local</span>}
            {provider.hasKey ? <span className="badge ok">key</span> : provider.requiresKey ? <span className="badge warn">no key</span> : null}
            {provider.isCustom && provider.reasoningEnabled ? <span className="badge ok">reasoning</span> : null}
            {isSelected && <span className="badge ok">default</span>}
          </div>
          <span className="provider-sub" title={provider.baseUrl}>
            {provider.baseUrl}
          </span>
        </div>
        <span className="model-meta">{provider.modelCount ? `${provider.modelCount} models` : "no models"}</span>
        <ChevronRight size={16} className={`provider-chevron${open ? " rot90" : ""}`} />
      </div>

      {open && (
        <div className="section-body">
          {provider.description && <p className="provider-description">{provider.description}</p>}
          <div className="provider-links">
            {provider.docsUrl && (
              <a className="provider-docs-link" href={provider.docsUrl} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
                Documentation <ExternalLink size={14} />
              </a>
            )}
            {provider.isCustom && <span className="provider-domain">{providerDomain(provider) || "custom endpoint"}</span>}
          </div>
          <div className="row">
            <div className="field">
              <label>Base URL</label>
              <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" />
            </div>
            <div className="field">
              <label>API key {provider.hasKey ? "(saved — leave blank to keep)" : "(optional)"}</label>
              <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={provider.hasKey ? "••••••••" : "sk-…"} />
            </div>
            <button className="btn" disabled={savingKey} onClick={saveConfig}>
              {savingKey ? "Saving…" : "Save"}
            </button>
            <button className="btn" disabled={loading} onClick={() => void load(true)}>
              <RefreshCw size={15} /> Fetch models
            </button>
          </div>

          {error && <div className="error-box">{error}</div>}

          {provider.isCustom && (
            <div className="stack">
              <div className="spread">
                <span className="subhead">Custom headers</span>
                <button className="btn" onClick={toggleHeaders}>
                  {showHeaders ? "Hide" : headerCount ? `Edit (${headerCount})` : "Add"}
                </button>
              </div>
              {showHeaders && <HeaderEditor pairs={headers} onChange={setHeaders} />}
              <div className="hint">Optional key-value headers sent on every request to this provider. Save to apply.</div>
            </div>
          )}

          {provider.isCustom && (
            <ReasoningEditor
              enabled={reasoningEnabled}
              effort={reasoningEffort}
              onToggle={setReasoningEnabled}
              onEffort={setReasoningEffort}
            />
          )}

          <div className="search">
            <Search size={16} />
            <input value={modelQuery} onChange={(e) => setModelQuery(e.target.value)} placeholder={`Search models in ${provider.name}…`} />
            {modelQuery && (
              <button className="icon-btn" onClick={() => setModelQuery("")}>
                <X size={14} />
              </button>
            )}
          </div>

          <div className="model-list">
            {loading && <div className="empty">Fetching models…</div>}
            {!loading && filtered.length === 0 && (
              <div className="empty">{models.length === 0 ? "No models cached. Click “Fetch models” or add one manually." : "No models match your search."}</div>
            )}
            {filtered.slice(0, 400).map((model) => (
              <ModelRow
                key={model.id}
                model={model}
                providerId={provider.id}
                selected={settings.default_provider === provider.id && settings.default_model === model.id}
                onSelect={() => onSelectModel(provider.id, model.id)}
                onOverridden={setModels}
                onProvidersChanged={onProvidersChanged}
              />
            ))}
          </div>

          <div className="hint">
            Missing context window or vision info? Use the arrow on a model to enter it manually (k = thousands, m = millions).
          </div>

          {provider.isCustom && (
            <div className="manual-form">
              <span className="subhead">Add model manually</span>
              <div className="row">
                <div className="field">
                  <label>Model ID</label>
                  <input value={manual.id} onChange={(e) => setManual({ ...manual, id: e.target.value })} placeholder="e.g. my-model-v1" />
                </div>
                <div className="field">
                  <label>Context limit</label>
                  <input value={manual.context} onChange={(e) => setManual({ ...manual, context: e.target.value })} placeholder="128k or 1m" />
                </div>
                <div className="field">
                  <label>Output limit</label>
                  <input value={manual.output} onChange={(e) => setManual({ ...manual, output: e.target.value })} placeholder="8k" />
                </div>
                <div className="field" style={{ maxWidth: 130 }}>
                  <label>Vision</label>
                  <label className="check-row" style={{ height: 34 }}>
                    <input
                      type="checkbox"
                      checked={manual.vision === "yes"}
                      onChange={(e) => setManual({ ...manual, vision: e.target.checked ? "yes" : "no" })}
                    />
                    <span>{manual.vision === "yes" ? "Yes" : "No"}</span>
                  </label>
                </div>
                <button className="btn primary" disabled={manualBusy} onClick={addManualModel}>
                  {manualBusy ? "Adding…" : "Add model"}
                </button>
              </div>
              {manualError && <div className="error-box">{manualError}</div>}
              <div className="hint">
                Model ID, context limit and output limit are required. Add as many models as you need; manual models survive
                “Fetch models”.
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}


type SettingsTab =
  | "models"
  | "preferences"
  | "context"
  | "memory"
  | "search"
  | "connectors"
  | "mcp"
  | "acp"
  | "acp-agents"
  | "voice"
  | "data"
  | "about";

const SETTINGS_TABS: SettingsTab[] = [
  "models",
  "preferences",
  "context",
  "memory",
  "search",
  "connectors",
  "mcp",
  "acp",
  "acp-agents",
  "voice",
  "data",
  "about",
];

export function SettingsPage({ onChanged }: Props) {
  const navigate = useNavigate();
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [meta, setMeta] = useState<{ datadir: string; defaultWorkspace: string; platform: string } | null>(null);
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState<SettingsTab>(() => {
    const requested = searchParams.get("tab");
    return SETTINGS_TABS.includes(requested as SettingsTab) ? (requested as SettingsTab) : "models";
  });
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: "", baseUrl: "", apiKey: "" });
  const [formHeaders, setFormHeaders] = useState<HeaderPair[]>([]);
  const [showFormHeaders, setShowFormHeaders] = useState(false);
  const [formReasoning, setFormReasoning] = useState(false);
  const [formEffort, setFormEffort] = useState("default");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectError, setSelectError] = useState<string | null>(null);
  const [effort, setEffort] = useState("default");
  const [customEffort, setCustomEffort] = useState("");
  const [temperature, setTemperature] = useState("");
  const [generationBusy, setGenerationBusy] = useState(false);
  const [generationError, setGenerationError] = useState<string | null>(null);
  const [generationNotice, setGenerationNotice] = useState<string | null>(null);
  const [contextMethod, setContextMethod] = useState<ContextMethod>("compaction");
  const [contextCompact, setContextCompact] = useState("90");
  const [contextSliding, setContextSliding] = useState("99");
  const [contextRemove, setContextRemove] = useState("30");
  const [contextSubagents, setContextSubagents] = useState(true);
  const [contextBusy, setContextBusy] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);
  const [contextNotice, setContextNotice] = useState<string | null>(null);
  const [generativeUi, setGenerativeUi] = useState(true);
  const [generativeUiBusy, setGenerativeUiBusy] = useState(false);
  const [generativeUiError, setGenerativeUiError] = useState<string | null>(null);
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [memorySubagents, setMemorySubagents] = useState(false);
  const [memoryAgentEnabled, setMemoryAgentEnabled] = useState(true);
  const [memoryAgentInterval, setMemoryAgentInterval] = useState("15");
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [memoryNotice, setMemoryNotice] = useState<string | null>(null);
  const [searchData, setSearchData] = useState<SearchConfigView | null>(null);
  const [searchProvider, setSearchProvider] = useState<SearchProvider>("duckduckgo");
  const [scrapeProvider, setScrapeProvider] = useState<ScrapeProvider>("builtin");
  const [searchKeys, setSearchKeys] = useState<Record<string, string>>({});
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchNotice, setSearchNotice] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [imported, setImported] = useState<{ id: string; title: string } | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const [sidebarWidths, setSidebarWidths] = useState(() => ({
    global: readSidebarWidth(SIDEBAR_WIDTH_KEYS.global, SIDEBAR_WIDTH_DEFAULTS.global),
    panelMenu: readSidebarWidth(SIDEBAR_WIDTH_KEYS.panelMenu, SIDEBAR_WIDTH_DEFAULTS.panelMenu),
    panelFull: readSidebarWidth(SIDEBAR_WIDTH_KEYS.panelFull, SIDEBAR_WIDTH_DEFAULTS.panelFull),
    customGlobal: hasSidebarWidth(SIDEBAR_WIDTH_KEYS.global),
    customPanelMenu: hasSidebarWidth(SIDEBAR_WIDTH_KEYS.panelMenu),
    customPanelFull: hasSidebarWidth(SIDEBAR_WIDTH_KEYS.panelFull),
  }));
  const [sidebarNotice, setSidebarNotice] = useState<string | null>(null);
  const [connectorData, setConnectorData] = useState<ConnectorsResponse | null>(null);
  const [connectorKey, setConnectorKey] = useState("");
  const [connectorUserId, setConnectorUserId] = useState("mistgram");
  const [connectorBusy, setConnectorBusy] = useState(false);
  const [connectorError, setConnectorError] = useState<string | null>(null);
  const [connectorNotice, setConnectorNotice] = useState<string | null>(null);
  const [mcpData, setMcpData] = useState<McpResponse | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [acpData, setAcpData] = useState<AcpOverview | null>(null);
  const [acpBusy, setAcpBusy] = useState(false);
  const [acpError, setAcpError] = useState<string | null>(null);
  const [acpCopied, setAcpCopied] = useState<"json" | "command" | null>(null);

  const refreshSidebarWidths = () => {
    setSidebarWidths({
      global: readSidebarWidth(SIDEBAR_WIDTH_KEYS.global, SIDEBAR_WIDTH_DEFAULTS.global),
      panelMenu: readSidebarWidth(SIDEBAR_WIDTH_KEYS.panelMenu, SIDEBAR_WIDTH_DEFAULTS.panelMenu),
      panelFull: readSidebarWidth(SIDEBAR_WIDTH_KEYS.panelFull, SIDEBAR_WIDTH_DEFAULTS.panelFull),
      customGlobal: hasSidebarWidth(SIDEBAR_WIDTH_KEYS.global),
      customPanelMenu: hasSidebarWidth(SIDEBAR_WIDTH_KEYS.panelMenu),
      customPanelFull: hasSidebarWidth(SIDEBAR_WIDTH_KEYS.panelFull),
    });
  };

  const resetSidebar = (keys: readonly string[], label: string) => {
    resetSidebarWidths(keys);
    refreshSidebarWidths();
    setSidebarNotice(`${label} reset to the default size.`);
  };

  useEffect(() => {
    if (!sidebarNotice) return;
    const timer = setTimeout(() => setSidebarNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [sidebarNotice]);

  const reload = async () => {
    const [providersRes, settingsRes] = await Promise.all([api.providers(), api.settings()]);
    setProviders(providersRes.providers);
    setSettings(settingsRes.settings);
    setMeta({ datadir: settingsRes.datadir, defaultWorkspace: settingsRes.defaultWorkspace, platform: settingsRes.platform });
    const savedEffort = settingsRes.settings.reasoning_effort ?? "default";
    setEffort(savedEffort);
    setCustomEffort(REASONING_PRESETS.includes(savedEffort) ? "" : savedEffort);
    setTemperature(settingsRes.settings.temperature == null ? "" : String(settingsRes.settings.temperature));
    const context = settingsRes.context ?? {
      method: settingsRes.settings.context_method ?? "compaction",
      compactThreshold: settingsRes.settings.context_compact_threshold ?? 90,
      slidingThreshold: settingsRes.settings.context_sliding_threshold ?? 99,
      slidingRemovePercent: settingsRes.settings.context_sliding_remove_percent ?? 30,
      subagents: settingsRes.settings.context_subagents ?? true,
    };
    setContextMethod(context.method);
    setContextCompact(String(context.compactThreshold));
    setContextSliding(String(context.slidingThreshold));
    setContextRemove(String(context.slidingRemovePercent));
    setContextSubagents(context.subagents);
    setGenerativeUi(settingsRes.generativeUi?.enabled ?? settingsRes.settings.generative_ui ?? true);
    setMemoryEnabled(settingsRes.settings.memory_enabled ?? true);
    setMemorySubagents(settingsRes.settings.memory_subagents ?? false);
    setMemoryAgentEnabled(
      settingsRes.memoryAgent?.enabled ?? settingsRes.settings.memory_agent_enabled ?? true,
    );
    setMemoryAgentInterval(
      String(settingsRes.memoryAgent?.intervalMinutes ?? settingsRes.settings.memory_agent_interval_minutes ?? 15),
    );
    if (settingsRes.search) {
      setSearchData(settingsRes.search);
      setSearchProvider(settingsRes.search.provider);
      setScrapeProvider(settingsRes.search.scrapeProvider);
    } else {
      setSearchProvider(settingsRes.settings.search_provider ?? "duckduckgo");
      setScrapeProvider(settingsRes.settings.scrape_provider ?? "builtin");
    }
    onChanged();
  };

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (tab !== "mcp") return;
    setMcpError(null);
    api
      .mcp()
      .then((res) => setMcpData(res))
      .catch((err) => setMcpError((err as Error).message));
  }, [tab]);

  useEffect(() => {
    if (tab !== "acp") return;
    setAcpError(null);
    api
      .acp()
      .then((res) => setAcpData(res))
      .catch((err) => setAcpError((err as Error).message));
  }, [tab]);

  useEffect(() => {
    if (tab !== "connectors") return;
    setConnectorError(null);
    api
      .connectors()
      .then((res) => {
        setConnectorData(res);
        setConnectorUserId(res.userId);
        if (res.error) setConnectorError(res.error);
      })
      .catch((err) => setConnectorError((err as Error).message));
  }, [tab]);

  const saveConnectorSettings = async (options: { clearKey?: boolean; subAgentAccess?: boolean } = {}) => {
    if (!options.clearKey && options.subAgentAccess === undefined && !connectorData?.apiKeySet && !connectorKey.trim()) {
      setConnectorError("Enter your Composio API key first.");
      return;
    }
    setConnectorBusy(true);
    setConnectorError(null);
    setConnectorNotice(null);
    try {
      const body: { apiKey?: string; userId?: string; subAgentAccess?: boolean } = {};
      if (options.clearKey) body.apiKey = "";
      else if (connectorKey.trim()) body.apiKey = connectorKey.trim();
      if (options.subAgentAccess !== undefined) body.subAgentAccess = options.subAgentAccess;
      if (connectorUserId.trim() && connectorUserId.trim() !== connectorData?.userId) {
        body.userId = connectorUserId.trim();
      }
      const res = await api.saveConnectorSettings(body);
      setConnectorData(res);
      setConnectorUserId(res.userId);
      setConnectorKey("");
      if (res.error) setConnectorError(res.error);
      else setConnectorNotice(options.clearKey ? "Composio API key removed." : "Composio settings saved.");
    } catch (err) {
      setConnectorError((err as Error).message);
    } finally {
      setConnectorBusy(false);
    }
  };

  const saveSearchSettings = async (extra: Record<string, string> = {}) => {
    setSearchBusy(true);
    setSearchError(null);
    setSearchNotice(null);
    try {
      const body: Record<string, unknown> = {
        search_provider: searchProvider,
        scrape_provider: scrapeProvider,
        ...extra,
      };
      for (const [key, value] of Object.entries(searchKeys)) {
        if (value.trim()) body[key] = value.trim();
      }
      const res = await api.saveSettings(body);
      setSettings(res.settings);
      if (res.search) {
        setSearchData(res.search);
        setSearchProvider(res.search.provider);
        setScrapeProvider(res.search.scrapeProvider);
      }
      setSearchKeys({});
      setSearchNotice("Search settings saved.");
      onChanged();
    } catch (err) {
      setSearchError((err as Error).message);
    } finally {
      setSearchBusy(false);
    }
  };

  const renderSearchKeyField = (settingKey: string, keyName: keyof SearchConfigView["keys"]) => {
    const field = SEARCH_KEY_FIELDS[settingKey];
    const saved = searchData?.keys[keyName];
    const stored = saved?.source === "stored";
    const inputId = `search-key-${settingKey}`;
    return (
      <div className="search-key">
        <div className="field">
          <label htmlFor={inputId}>{field.label}</label>
          <div className="search-key-input">
            <input
              id={inputId}
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-describedby={`${inputId}-hint`}
              aria-invalid={searchError ? true : undefined}
              value={searchKeys[settingKey] ?? ""}
              placeholder={saved?.preview ? `Saved ${saved.preview}` : field.placeholder}
              onChange={(event) => setSearchKeys((prev) => ({ ...prev, [settingKey]: event.target.value }))}
              disabled={searchBusy}
            />
            {stored ? (
              <button
                type="button"
                className="btn"
                disabled={searchBusy}
                onClick={() => saveSearchSettings({ [settingKey]: "" })}
              >
                Remove key
              </button>
            ) : null}
          </div>
        </div>
        <div className="hint" id={`${inputId}-hint`}>
          {stored
            ? `A key is saved for ${field.provider}. Paste a new key to replace it.`
            : saved?.source === "env"
              ? `Using ${saved.envVar} from the environment. Store a key here to override it.`
              : `No key saved for ${field.provider}.`}
        </div>
      </div>
    );
  };

  const searchCredential = SEARCH_PROVIDER_CREDENTIALS[searchProvider];

  const selectModel = async (providerId: string, modelId: string) => {
    setSelectError(null);
    try {
      const res = await api.saveSettings({ default_provider: providerId, default_model: modelId });
      setSettings(res.settings);
      onChanged();
    } catch (err) {
      setSelectError((err as Error).message);
    }
  };

  const addProvider = async () => {
    if (!form.name.trim() || !form.baseUrl.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { id } = await api.createProvider({
        name: form.name.trim(),
        baseUrl: form.baseUrl.trim(),
        apiKey: form.apiKey.trim() || null,
        headers: pairsToHeaders(formHeaders),
        reasoningEnabled: formReasoning,
        reasoningEffort: formReasoning ? formEffort.trim() || null : null,
      });
      await api.refreshModels(id).catch(() => null);
      setForm({ name: "", baseUrl: "", apiKey: "" });
      setFormHeaders([]);
      setShowFormHeaders(false);
      setFormReasoning(false);
      setFormEffort("default");
      setAdding(false);
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveEffort = async (value: string) => {
    setEffort(value);
    const saved = value === "custom" ? customEffort || "default" : value;
    const res = await api.saveSettings({ reasoning_effort: saved });
    setSettings((prev) => (prev ? { ...prev, reasoning_effort: res.settings.reasoning_effort } : prev));
    onChanged();
  };

  const applyGeneration = async (temperatureValue: number | null) => {
    setGenerationBusy(true);
    setGenerationError(null);
    setGenerationNotice(null);
    try {
      const res = await api.saveSettings({ temperature: temperatureValue });
      setSettings(res.settings);
      setTemperature(res.settings.temperature == null ? "" : String(res.settings.temperature));
      setGenerationNotice("Generation settings saved. They apply to the next request.");
      onChanged();
    } catch (err) {
      setGenerationError((err as Error).message);
    } finally {
      setGenerationBusy(false);
    }
  };

  const saveGeneration = () => {
    const temperatureRaw = temperature.trim();
    let temperatureValue: number | null = null;
    if (temperatureRaw) {
      const parsed = Number(temperatureRaw);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) {
        setGenerationError("Temperature must be a number between 0 and 2.");
        return;
      }
      temperatureValue = Math.round(parsed * 100) / 100;
    }

    void applyGeneration(temperatureValue);
  };

  const resetGeneration = () => {
    setTemperature("");
    void applyGeneration(null);
  };

  useEffect(() => {
    if (!generationNotice) return;
    const timer = setTimeout(() => setGenerationNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [generationNotice]);

  const saveContext = async () => {
    const compact = Number(contextCompact);
    const sliding = Number(contextSliding);
    const remove = Number(contextRemove);
    if (!Number.isFinite(compact) || compact < 1 || compact > 100) {
      setContextError("Compaction threshold must be between 1 and 100.");
      return;
    }
    if (!Number.isFinite(sliding) || sliding < 1 || sliding > 100) {
      setContextError("Sliding threshold must be between 1 and 100.");
      return;
    }
    if (!Number.isFinite(remove) || remove < 5 || remove > 100) {
      setContextError("Removal amount must be between 5 and 100.");
      return;
    }
    setContextBusy(true);
    setContextError(null);
    setContextNotice(null);
    try {
      const res = await api.saveSettings({
        context_method: contextMethod,
        context_compact_threshold: Math.round(compact),
        context_sliding_threshold: Math.round(sliding),
        context_sliding_remove_percent: Math.round(remove),
        context_subagents: contextSubagents,
      });
      setSettings(res.settings);
      setContextNotice("Context settings saved. They apply to the next request.");
      onChanged();
    } catch (err) {
      setContextError((err as Error).message);
    } finally {
      setContextBusy(false);
    }
  };

  useEffect(() => {
    if (!contextNotice) return;
    const timer = setTimeout(() => setContextNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [contextNotice]);

  const saveGenerativeUi = async (enabled: boolean) => {
    setGenerativeUiBusy(true);
    setGenerativeUiError(null);
    setGenerativeUi(enabled);
    try {
      const res = await api.saveSettings({ generative_ui: enabled });
      setSettings(res.settings);
      setGenerativeUi(res.settings.generative_ui ?? enabled);
      onChanged();
    } catch (err) {
      setGenerativeUi(!enabled);
      setGenerativeUiError((err as Error).message);
    } finally {
      setGenerativeUiBusy(false);
    }
  };

  const saveMemory = async (patch: {
    memory_enabled?: boolean;
    memory_subagents?: boolean;
    memory_agent_enabled?: boolean;
    memory_agent_interval_minutes?: number;
  }) => {
    setMemoryBusy(true);
    setMemoryError(null);
    setMemoryNotice(null);
    const previous = {
      enabled: memoryEnabled,
      subagents: memorySubagents,
      agentEnabled: memoryAgentEnabled,
      agentInterval: memoryAgentInterval,
    };
    if (patch.memory_enabled !== undefined) setMemoryEnabled(patch.memory_enabled);
    if (patch.memory_subagents !== undefined) setMemorySubagents(patch.memory_subagents);
    if (patch.memory_agent_enabled !== undefined) setMemoryAgentEnabled(patch.memory_agent_enabled);
    if (patch.memory_agent_interval_minutes !== undefined) {
      setMemoryAgentInterval(String(patch.memory_agent_interval_minutes));
    }
    try {
      const res = await api.saveSettings(patch);
      setSettings(res.settings);
      setMemoryEnabled(res.settings.memory_enabled ?? true);
      setMemorySubagents(res.settings.memory_subagents ?? false);
      setMemoryAgentEnabled(res.settings.memory_agent_enabled ?? true);
      setMemoryAgentInterval(String(res.settings.memory_agent_interval_minutes ?? 15));
      setMemoryNotice("Memory settings saved.");
      onChanged();
    } catch (err) {
      setMemoryEnabled(previous.enabled);
      setMemorySubagents(previous.subagents);
      setMemoryAgentEnabled(previous.agentEnabled);
      setMemoryAgentInterval(previous.agentInterval);
      setMemoryError((err as Error).message);
    } finally {
      setMemoryBusy(false);
    }
  };

  const saveMemoryAgentInterval = async () => {
    const parsed = Number(memoryAgentInterval);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 1440) {
      setMemoryError("The memory agent interval must be between 1 and 1440 minutes.");
      return;
    }
    await saveMemory({ memory_agent_interval_minutes: Math.round(parsed) });
  };

  useEffect(() => {
    if (!memoryNotice) return;
    const timer = setTimeout(() => setMemoryNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [memoryNotice]);

  const changeWorkspace = async (path: string) => {
    await api.setDefaultWorkspace(path);
    setPickerOpen(false);
    await reload();
  };

  const toggleFormHeaders = () => {
    if (!showFormHeaders && formHeaders.length === 0) setFormHeaders([{ key: "", value: "" }]);
    setShowFormHeaders(!showFormHeaders);
  };

  const importChat = async (file: File) => {
    setImportBusy(true);
    setImportError(null);
    setImported(null);
    try {
      const text = await file.text();
      const payload = JSON.parse(text) as ExportPayload;
      if (!payload || typeof payload !== "object" || !Array.isArray(payload.events) || !payload.session) {
        throw new Error("This file is not a Mistgram chat export.");
      }
      const res = await api.importSession(payload);
      setImported({ id: res.session.id, title: res.session.title });
      await reload();
    } catch (err) {
      setImportError((err as Error).message);
    } finally {
      setImportBusy(false);
      if (importRef.current) importRef.current.value = "";
    }
  };

  const filteredProviders = useMemo(() => {
    const q = query.toLowerCase().trim();
    if (!q) return providers;
    return providers.filter((p) => p.name.toLowerCase().includes(q) || p.id.includes(q) || p.baseUrl.toLowerCase().includes(q));
  }, [providers, query]);

  const effortOptions = ["default", "low", "medium", "high", "max", "custom"];
  const effortIsPreset = REASONING_PRESETS.includes(effort);
  const activeProvider = providers.find((provider) => provider.id === settings?.default_provider) ?? null;
  const customCount = providers.filter((provider) => provider.isCustom).length;

  const acpAgentInfo = acpData?.agents.find((agent) => agent.name === acpData.selectedAgent) ?? null;
  const changeAcpAgent = async (name: string) => {
    setAcpBusy(true);
    setAcpError(null);
    try {
      setAcpData(await api.saveAcpAgent(name));
    } catch (err) {
      setAcpError((err as Error).message);
    } finally {
      setAcpBusy(false);
    }
  };
  const syncAcpConfigFile = async () => {
    setAcpBusy(true);
    setAcpError(null);
    try {
      setAcpData(await api.syncAcp());
    } catch (err) {
      setAcpError((err as Error).message);
    } finally {
      setAcpBusy(false);
    }
  };
  const copyAcp = async (kind: "json" | "command", value: string) => {
    if (!(await copyText(value))) return;
    setAcpCopied(kind);
    setTimeout(() => setAcpCopied(null), 2000);
  };

  return (
    <div className="settings-page">
      <header className="settings-topbar">
        <button className="settings-back" onClick={() => navigate(-1)} title="Back">
          <ArrowLeft size={17} />
          <span>Back</span>
        </button>
        <div className="settings-heading">
          <h1>Settings</h1>
          <p>Manage providers, models, keys, and reasoning.</p>
        </div>
        <button className="btn primary" onClick={() => navigate(-1)}>
          Done
        </button>
      </header>

      <div className="settings-layout">
        <nav className="settings-nav">
          <div className="settings-nav-label">Settings</div>
          <button className={`settings-nav-item${tab === "models" ? " active" : ""}`} onClick={() => setTab("models")}>
            <Layers size={17} />
            <span>Models</span>
            <span className="settings-nav-count">{providers.length}</span>
          </button>
          <button className={`settings-nav-item${tab === "preferences" ? " active" : ""}`} onClick={() => setTab("preferences")}>
            <SlidersHorizontal size={17} />
            <span>Preferences</span>
          </button>
          <button className={`settings-nav-item${tab === "context" ? " active" : ""}`} onClick={() => setTab("context")}>
            <Gauge size={17} />
            <span>Context</span>
          </button>
          <button className={`settings-nav-item${tab === "memory" ? " active" : ""}`} onClick={() => setTab("memory")}>
            <Brain size={17} />
            <span>Memory</span>
          </button>
          <button className={`settings-nav-item${tab === "search" ? " active" : ""}`} onClick={() => setTab("search")}>
            <Search size={17} />
            <span>Search</span>
          </button>
          <button className={`settings-nav-item${tab === "connectors" ? " active" : ""}`} onClick={() => setTab("connectors")}>
            <Plug size={17} />
            <span>Connectors</span>
            {connectorData?.connectedCount ? (
              <span className="settings-nav-count">{connectorData.connectedCount}</span>
            ) : null}
          </button>
          <button className={`settings-nav-item${tab === "mcp" ? " active" : ""}`} onClick={() => setTab("mcp")}>
            <McpIcon size={19} />
            <span>MCP</span>
            {mcpData?.counts.connected ? (
              <span className="settings-nav-count">{mcpData.counts.connected}</span>
            ) : null}
          </button>
          <button className={`settings-nav-item${tab === "acp" ? " active" : ""}`} onClick={() => setTab("acp")}>
            <Cable size={17} />
            <span>ACP</span>
          </button>
          <button
            className={`settings-nav-item${tab === "acp-agents" ? " active" : ""}`}
            onClick={() => setTab("acp-agents")}
          >
            <Bot size={17} />
            <span>ACP agents</span>
          </button>
          <button className={`settings-nav-item${tab === "voice" ? " active" : ""}`} onClick={() => setTab("voice")}>
            <Volume2 size={17} />
            <span>Voice</span>
          </button>
          <button className={`settings-nav-item${tab === "data" ? " active" : ""}`} onClick={() => setTab("data")}>
            <Database size={17} />
            <span>Data</span>
          </button>
          <button className={`settings-nav-item${tab === "about" ? " active" : ""}`} onClick={() => setTab("about")}>
            <Info size={17} />
            <span>About</span>
          </button>
          <div className="settings-nav-foot">
            <span>Mistgram</span>
            <span>{providers.length} providers</span>
          </div>
        </nav>

        <main className="settings-main">
          {tab === "models" && (
            <>
              <div className="settings-page-head">
                <div>
                  <h2>Models &amp; providers</h2>
                  <p>Connect an OpenAI-compatible API, then choose the model Mistgram should use.</p>
                </div>
                <button className="btn" onClick={() => setAdding((value) => !value)}>
                  {adding ? "Cancel" : "Add provider"}
                </button>
              </div>

              <div className="settings-summary">
                <div className="settings-summary-item">
                  <span>Providers</span>
                  <strong>{providers.length}</strong>
                </div>
                <div className="settings-summary-item">
                  <span>Custom</span>
                  <strong>{customCount}</strong>
                </div>
                <div className="settings-summary-item wide">
                  <span>Active model</span>
                  <strong title={settings?.default_model ?? undefined}>{settings?.default_model ?? "None selected"}</strong>
                </div>
              </div>

              <div className="search">
                <Search size={16} />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search providers…" />
                {query && (
                  <button className="icon-btn" onClick={() => setQuery("")} title="Clear search">
                    <X size={14} />
                  </button>
                )}
              </div>

              {selectError && <div className="error-box">{selectError}</div>}

              {adding && (
                <section className="settings-card">
                  <div className="settings-card-head">
                    <div>
                      <h3>Add provider</h3>
                      <p>Any OpenAI-compatible endpoint works. Local providers do not require a key.</p>
                    </div>
                  </div>
                  <div className="settings-card-body">
                    <div className="settings-form-grid">
                      <div className="field">
                        <label>Provider name</label>
                        <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="My provider" />
                      </div>
                      <div className="field">
                        <label>Base URL</label>
                        <input value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://api.example.com/v1" />
                      </div>
                      <div className="field">
                        <label>API key (optional)</label>
                        <input type="password" value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} placeholder="sk-…" />
                      </div>
                    </div>

                    <div className="stack">
                      <div className="spread">
                        <span className="subhead">Custom headers</span>
                        <button className="btn" onClick={toggleFormHeaders}>
                          {showFormHeaders ? "Hide" : formHeaders.length ? `Edit (${formHeaders.length})` : "Add"}
                        </button>
                      </div>
                      {showFormHeaders && <HeaderEditor pairs={formHeaders} onChange={setFormHeaders} />}
                      <div className="hint">Optional key-value headers sent on every request to this provider.</div>
                    </div>

                    <ReasoningEditor
                      enabled={formReasoning}
                      effort={formEffort}
                      onToggle={setFormReasoning}
                      onEffort={setFormEffort}
                    />

                    <div className="settings-form-actions">
                      <button className="btn primary" disabled={busy} onClick={addProvider}>
                        {busy ? "Adding…" : "Add & fetch models"}
                      </button>
                    </div>

                    <div className="hint">
                      Models are fetched automatically from <code>/models</code>. You can also add models manually after creating
                      the provider.
                    </div>
                    {error && <div className="error-box">{error}</div>}
                  </div>
                </section>
              )}

              <div className="provider-list">
                {filteredProviders.map((provider) => (
                  <ProviderCard
                    key={provider.id}
                    provider={provider}
                    settings={settings ?? { default_provider: null, default_model: null, default_workspace: null, reasoning_effort: "default", temperature: null, pinned_sessions: [] }}
                    onSelectModel={selectModel}
                    onProvidersChanged={() => void reload()}
                  />
                ))}
              </div>

              {filteredProviders.length === 0 && <div className="empty">No providers match “{query}”.</div>}

              <div className="settings-note">
                Mistgram talks to any OpenAI-compatible API. Built-in providers: {providers.length - customCount} · custom: {customCount}
              </div>
            </>
          )}

          {tab === "preferences" && (
            <>
              <div className="settings-page-head">
                <div>
                  <h2>Preferences</h2>
                  <p>Defaults applied to new chats and requests.</p>
                </div>
              </div>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Active model</h3>
                    <p>The provider and model used for new chats.</p>
                  </div>
                  <button className="btn" onClick={() => setTab("models")}>
                    Change
                  </button>
                </div>
                <div className="settings-card-body">
                  <div className="settings-active-model">
                    <ProviderLink provider={activeProvider} size={42} />
                    <div className="settings-active-model-text">
                      <span className="settings-kicker">{activeProvider?.name ?? "No provider selected"}</span>
                      <strong>{settings?.default_model ?? "No model selected"}</strong>
                      <span>{activeProvider?.baseUrl ?? "Choose a provider and model in Models."}</span>
                    </div>
                  </div>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Reasoning</h3>
                    <p>Default effort sent to providers that support reasoning controls.</p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <div className="settings-form-grid">
                    <div className="field" style={{ maxWidth: 280 }}>
                      <label>Default reasoning effort</label>
                      <select value={effortIsPreset ? effort : "custom"} onChange={(e) => void saveEffort(e.target.value)}>
                        {effortOptions.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    </div>
                    {!effortIsPreset && (
                      <div className="field" style={{ maxWidth: 280 }}>
                        <label>Custom value</label>
                        <input
                          value={customEffort}
                          placeholder="e.g. minimal"
                          onChange={(e) => setCustomEffort(e.target.value)}
                          onBlur={() => void saveEffort("custom")}
                        />
                      </div>
                    )}
                  </div>
                  <div className="hint">
                    Sent as <code>reasoning_effort</code>. “default” inherits the provider setting; when both are default, the
                    field is omitted. Changes save automatically.
                  </div>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Generation</h3>
                    <p>Sampling temperature for model responses.</p>
                  </div>
                  <button className="btn" onClick={resetGeneration} disabled={generationBusy}>
                    Use provider defaults
                  </button>
                </div>
                <div className="settings-card-body">
                  <div className="settings-form-grid">
                    <div className="field">
                      <label>Temperature</label>
                      <input
                        inputMode="decimal"
                        value={temperature}
                        placeholder="Provider default"
                        onChange={(event) => {
                          setTemperature(event.target.value);
                          setGenerationError(null);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            saveGeneration();
                          }
                        }}
                        disabled={generationBusy}
                      />
                      <div className="settings-preset-row">
                        {TEMPERATURE_PRESETS.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            className={`settings-preset${temperature === preset.value ? " active" : ""}`}
                            onClick={() => {
                              setTemperature(preset.value);
                              setGenerationError(null);
                            }}
                            disabled={generationBusy}
                          >
                            {preset.label} <span>{preset.value}</span>
                          </button>
                        ))}
                      </div>
                      <div className="hint">
                        0 is focused and deterministic, 2 is the most random. Leave blank to use the provider default.
                      </div>
                    </div>
                  </div>
                  {generationError && <div className="error-box">{generationError}</div>}
                  {generationNotice && (
                    <div className="hint settings-reset-notice">
                      <Check size={13} /> {generationNotice}
                    </div>
                  )}
                  <div className="settings-form-actions">
                    <button className="btn primary" onClick={saveGeneration} disabled={generationBusy}>
                      {generationBusy ? "Saving…" : "Save generation settings"}
                    </button>
                  </div>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Workspace</h3>
                    <p>The default folder new chats start in. The agent always uses absolute paths.</p>
                  </div>
                  <button className="btn" onClick={() => setPickerOpen(true)}>
                    Change
                  </button>
                </div>
                <div className="settings-card-body">
                  <div className="field">
                    <label>Default workspace</label>
                    <input readOnly value={settings?.default_workspace ?? ""} placeholder="No workspace selected" />
                  </div>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Sidebar size</h3>
                    <p>Reset the drag-to-resize widths of the chat history sidebar and the chat panel.</p>
                  </div>
                  <button
                    className="btn"
                    onClick={() => resetSidebar(Object.values(SIDEBAR_WIDTH_KEYS), "All sidebar sizes")}
                  >
                    <RotateCcw size={14} /> Reset all
                  </button>
                </div>
                <div className="settings-card-body">
                  <div className="settings-reset-list">
                    <div className="settings-reset-row">
                      <div>
                        <strong>Global sidebar</strong>
                        <span>
                          {sidebarWidths.customGlobal ? `Custom ${sidebarWidths.global}px` : "Default size"}
                        </span>
                      </div>
                      <button className="btn" onClick={() => resetSidebar([SIDEBAR_WIDTH_KEYS.global], "Global sidebar")}>
                        Reset
                      </button>
                    </div>
                    <div className="settings-reset-row">
                      <div>
                        <strong>Chat panel menu</strong>
                        <span>
                          {sidebarWidths.customPanelMenu ? `Custom ${sidebarWidths.panelMenu}px` : "Default size"}
                        </span>
                      </div>
                      <button
                        className="btn"
                        onClick={() => resetSidebar([SIDEBAR_WIDTH_KEYS.panelMenu], "Chat panel menu")}
                      >
                        Reset
                      </button>
                    </div>
                    <div className="settings-reset-row">
                      <div>
                        <strong>Chat panel full view</strong>
                        <span>
                          {sidebarWidths.customPanelFull ? `Custom ${sidebarWidths.panelFull}px` : "Default size"}
                        </span>
                      </div>
                      <button
                        className="btn"
                        onClick={() => resetSidebar([SIDEBAR_WIDTH_KEYS.panelFull], "Chat panel full view")}
                      >
                        Reset
                      </button>
                    </div>
                  </div>
                  {sidebarNotice && (
                    <div className="hint settings-reset-notice">
                      <Check size={13} /> {sidebarNotice}
                    </div>
                  )}
                </div>
              </section>
            </>
          )}

          {tab === "context" && (
            <>
              <div className="settings-page-head">
                <div>
                  <h2>Context</h2>
                  <p>Choose how Mistgram keeps long conversations inside the model's context window.</p>
                </div>
              </div>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Method</h3>
                    <p>The policy runs before every model call, once estimated usage crosses the threshold.</p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <div className="context-method-grid">
                    {CONTEXT_METHOD_OPTIONS.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        className={`context-method-card${contextMethod === option.id ? " active" : ""}`}
                        onClick={() => {
                          setContextMethod(option.id);
                          setContextError(null);
                        }}
                        aria-pressed={contextMethod === option.id}
                      >
                        <span className="context-method-card-head">
                          <strong>{option.label}</strong>
                          {contextMethod === option.id && <Check size={14} />}
                        </span>
                        <span className="context-method-card-desc">{option.description}</span>
                      </button>
                    ))}
                  </div>
                  <div className="hint">
                    Both methods keep the system prompt, memory/knowledge and the latest user input untouched. Only older
                    turns are removed or summarized. The same policy is shared with sub-agents.
                  </div>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Compaction</h3>
                    <p>A separate summary agent replaces older turns with one dense summary.</p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <div className="settings-form-grid">
                    <div className="field" style={{ maxWidth: 260 }}>
                      <label>Trigger threshold (%)</label>
                      <input
                        inputMode="numeric"
                        value={contextCompact}
                        onChange={(event) => {
                          setContextCompact(event.target.value);
                          setContextError(null);
                        }}
                        disabled={contextBusy}
                      />
                      <div className="hint">Default 90%. The run starts when estimated usage reaches this share of the window.</div>
                    </div>
                  </div>
                  <div className="hint">
                    The summary agent uses your active model and has no output token budget — it writes as much as the context
                    needs. Its reasoning streams in a separate block; only the final summary replaces the old context. You can
                    watch every run from the history button in the chat header.
                  </div>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Sliding window</h3>
                    <p>Remove the oldest turns without calling another model.</p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <div className="settings-form-grid">
                    <div className="field" style={{ maxWidth: 260 }}>
                      <label>Trigger threshold (%)</label>
                      <input
                        inputMode="numeric"
                        value={contextSliding}
                        onChange={(event) => {
                          setContextSliding(event.target.value);
                          setContextError(null);
                        }}
                        disabled={contextBusy}
                      />
                      <div className="hint">Default 99%.</div>
                    </div>
                    <div className="field" style={{ maxWidth: 260 }}>
                      <label>Remove (% of context)</label>
                      <input
                        inputMode="numeric"
                        value={contextRemove}
                        onChange={(event) => {
                          setContextRemove(event.target.value);
                          setContextError(null);
                        }}
                        disabled={contextBusy}
                      />
                      <div className="hint">Default 30%. Whole old turns are dropped, never the latest input.</div>
                    </div>
                  </div>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Sub-agents</h3>
                    <p>Apply the selected method to every sub-agent run as well.</p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <label className="context-toggle">
                    <input
                      type="checkbox"
                      checked={contextSubagents}
                      onChange={(event) => setContextSubagents(event.target.checked)}
                      disabled={contextBusy}
                    />
                    <span>
                      <strong>Manage sub-agent context</strong>
                      <span>Sub-agents share this policy and the active model for compaction.</span>
                    </span>
                  </label>
                </div>
              </section>

              {contextError && <div className="error-box">{contextError}</div>}
              {contextNotice && (
                <div className="hint settings-reset-notice">
                  <Check size={13} /> {contextNotice}
                </div>
              )}
              <div className="settings-form-actions">
                <button className="btn primary" onClick={() => void saveContext()} disabled={contextBusy}>
                  {contextBusy ? "Saving…" : "Save context settings"}
                </button>
              </div>
            </>
          )}

          {tab === "memory" && (
            <>
              <div className="settings-page-head">
                <div>
                  <h2>Memory</h2>
                  <p>
                    Persistent files the agent reads and rewrites so it evolves between sessions. Everything lives in
                    <code> .mistgram/memory</code>.
                  </p>
                </div>
                <div className="skills-actions">
                  <button className="btn" onClick={() => navigate("/memory")}>
                    <Brain size={15} /> Open memory
                  </button>
                  <button className="btn" onClick={() => navigate("/knowledge")}>
                    <BookOpen size={15} /> Open knowledge
                  </button>
                </div>
              </div>

              {memoryError && <div className="error-box">{memoryError}</div>}
              {memoryNotice && (
                <div className="hint settings-reset-notice">
                  <Check size={13} /> {memoryNotice}
                </div>
              )}

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Generative UI</h3>
                    <p>
                      Lets the agent answer with a working interface instead of only text: charts, tables, forms,
                      calculators, plans, maps and steppers, streamed into the chat as it writes.
                    </p>
                  </div>
                  <span className={`badge ${generativeUi ? "ok" : "warn"}`}>{generativeUi ? "on" : "off"}</span>
                </div>
                <div className="settings-card-body">
                  <label className="context-toggle">
                    <input
                      type="checkbox"
                      checked={generativeUi}
                      onChange={(event) => void saveGenerativeUi(event.target.checked)}
                      disabled={generativeUiBusy}
                    />
                    <span>
                      <strong>Generate interactive answers</strong>
                      <span>
                        Adds the OpenUI Lang component library to the agent's instructions (~9k tokens per request).
                        Answers stay plain Markdown when a page would not help, and code blocks in chat are unaffected.
                      </span>
                    </span>
                  </label>
                  {generativeUiError && <div className="error-box">{generativeUiError}</div>}
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Memory</h3>
                    <p>
                      The master switch. When off, nothing is appended to a request, the agent stops searching memory,
                      and <code>memory_search</code> disappears from its tool list.
                    </p>
                  </div>
                  <span className={`badge ${memoryEnabled ? "ok" : "warn"}`}>{memoryEnabled ? "on" : "off"}</span>
                </div>
                <div className="settings-card-body">
                  <label className="context-toggle">
                    <input
                      type="checkbox"
                      checked={memoryEnabled}
                      onChange={(event) => void saveMemory({ memory_enabled: event.target.checked })}
                      disabled={memoryBusy}
                    />
                    <span>
                      <strong>Send memory with the first request</strong>
                      <span>
                        MEMORY.md, USER.md, SOUL.md, TEMP-MEMORY.md and every custom file marked for the first request
                        are appended once, to the first user message of a chat.
                      </span>
                    </span>
                  </label>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Memory agent</h3>
                    <p>
                      A background agent that watches the chat, reads the main agent's full context (its system prompt
                      is excluded) and rewrites the memory files so the next session starts smarter. It runs with the
                      same provider, model and reasoning settings as the main agent, and it never stops or steers a
                      running turn.
                    </p>
                  </div>
                  <span className={`badge ${memoryAgentEnabled ? "ok" : "warn"}`}>
                    {memoryAgentEnabled ? "on" : "off"}
                  </span>
                </div>
                <div className="settings-card-body">
                  <label className="context-toggle">
                    <input
                      type="checkbox"
                      checked={memoryAgentEnabled}
                      onChange={(event) => void saveMemory({ memory_agent_enabled: event.target.checked })}
                      disabled={memoryBusy}
                    />
                    <span>
                      <strong>Run the memory agent automatically</strong>
                      <span>
                        Starts a pass after the interval below with no new message in the chat. A pass runs in the
                        background, saves its events to SQLite like a sub-agent, and is visible live from the brain
                        button in the chat header.
                      </span>
                    </span>
                  </label>
                  <div className="field memory-agent-interval">
                    <label htmlFor="memory-agent-interval">Interval (minutes)</label>
                    <div className="memory-agent-interval-row">
                      <input
                        id="memory-agent-interval"
                        type="number"
                        min={1}
                        max={1440}
                        step={1}
                        value={memoryAgentInterval}
                        onChange={(event) => setMemoryAgentInterval(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") void saveMemoryAgentInterval();
                        }}
                        disabled={memoryBusy || !memoryAgentEnabled}
                      />
                      <button
                        className="btn"
                        onClick={() => void saveMemoryAgentInterval()}
                        disabled={memoryBusy || !memoryAgentEnabled}
                      >
                        Save interval
                      </button>
                    </div>
                    <div className="hint">
                      Measured from the last user message. Sending a new message resets the timer; after a pass finishes
                      nothing is scheduled until you send another message.
                    </div>
                  </div>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Sub-agents</h3>
                    <p>
                      Sub-agents run isolated conversations. Share memory with them so they start with the same project
                      context and can search it.
                    </p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <label className="context-toggle">
                    <input
                      type="checkbox"
                      checked={memorySubagents}
                      onChange={(event) => void saveMemory({ memory_subagents: event.target.checked })}
                      disabled={memoryBusy || !memoryEnabled}
                    />
                    <span>
                      <strong>Send memory to sub-agents</strong>
                      <span>
                        Adds the first-request files to each sub-agent run and grants <code>memory_search</code>.
                        {!memoryEnabled ? " Turn memory on first." : ""}
                      </span>
                    </span>
                  </label>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Files</h3>
                    <p>Mistgram creates these on first boot. The agent edits them with normal file tools.</p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <dl className="settings-meta">
                    <div>
                      <dt>MEMORY.md</dt>
                      <dd>Durable project facts, decisions, environment notes, lessons and open loops.</dd>
                    </div>
                    <div>
                      <dt>USER.md</dt>
                      <dd>Stable user profile, preferences, communication style and working agreements.</dd>
                    </div>
                    <div>
                      <dt>SOUL.md</dt>
                      <dd>Stable agent identity and operating principles.</dd>
                    </div>
                    <div>
                      <dt>TEMP-MEMORY.md</dt>
                      <dd>Short-lived notes for work in progress; the agent prunes completed or stale items.</dd>
                    </div>
                    <div>
                      <dt>memory.json</dt>
                      <dd>Registry with the absolute path, description and first-request flag of every file.</dd>
                    </div>
                  </dl>
                  <div className="hint">
                    Manage files, write content and toggle which ones are sent from the Memory page.
                  </div>
                </div>
              </section>
            </>
          )}

          {tab === "search" && (
            <>
              <div className="settings-page-head">
                <div>
                  <h2>Search</h2>
                  <p>
                    The agent uses these providers for web_search, image_search, GitHub repository search and fatch_web_urls.
                  </p>
                </div>
              </div>

              {searchError && (
                <div className="error-box" role="alert">
                  {searchError}
                </div>
              )}
              {searchNotice && (
                <div className="hint settings-reset-notice" role="status">
                  <Check size={13} />
                  <span>{searchNotice}</span>
                </div>
              )}

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Web search</h3>
                    <p>
                      DuckDuckGo works without a key. When it blocks automated traffic, the search falls back to Bing.
                      Tavily, Exa and SerpAPI need an API key.
                    </p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <div className="search-provider-grid" role="group" aria-label="Web search provider">
                    {SEARCH_PROVIDER_OPTIONS.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={searchProvider === option.id}
                        className={`search-provider-card${searchProvider === option.id ? " active" : ""}`}
                        onClick={() => {
                          setSearchProvider(option.id);
                          setSearchError(null);
                        }}
                      >
                        <span className="search-provider-card-head">
                          <strong>{option.label}</strong>
                          {searchProvider === option.id ? <Check size={14} /> : <span>{option.badge}</span>}
                        </span>
                        <span className="search-provider-card-desc">{option.description}</span>
                      </button>
                    ))}
                  </div>
                  {searchCredential ? (
                    renderSearchKeyField(searchCredential.setting, searchCredential.key)
                  ) : (
                    <div className="hint">DuckDuckGo needs no API key.</div>
                  )}
                  <div className="hint">
                    Image search uses the same provider, with the same keyless fallback. Exa has no image search, so image
                    queries always run on DuckDuckGo or Bing.
                  </div>
                  <div className="settings-form-actions">
                    <button className="btn primary" disabled={searchBusy} onClick={() => saveSearchSettings()}>
                      {searchBusy ? "Saving…" : "Save search settings"}
                    </button>
                  </div>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Page scraping</h3>
                    <p>fatch_web_urls reads pages with the built-in scraper unless Firecrawl is selected.</p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <div className="search-provider-grid" role="group" aria-label="Page scraping provider">
                    {SCRAPE_PROVIDER_OPTIONS.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={scrapeProvider === option.id}
                        className={`search-provider-card${scrapeProvider === option.id ? " active" : ""}`}
                        onClick={() => {
                          setScrapeProvider(option.id);
                          setSearchError(null);
                        }}
                      >
                        <span className="search-provider-card-head">
                          <strong>{option.label}</strong>
                          {scrapeProvider === option.id ? <Check size={14} /> : <span>{option.badge}</span>}
                        </span>
                        <span className="search-provider-card-desc">{option.description}</span>
                      </button>
                    ))}
                  </div>
                  {scrapeProvider === "firecrawl" ? (
                    renderSearchKeyField("scrape_firecrawl_key", "firecrawl")
                  ) : (
                    <div className="hint">The built-in scraper needs no API key.</div>
                  )}
                  <div className="settings-form-actions">
                    <button className="btn primary" disabled={searchBusy} onClick={() => saveSearchSettings()}>
                      {searchBusy ? "Saving…" : "Save scraper settings"}
                    </button>
                  </div>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>GitHub</h3>
                    <p>Repository search calls the GitHub API directly. A token raises the rate limit.</p>
                  </div>
                </div>
                <div className="settings-card-body">
                  {renderSearchKeyField("search_github_token", "github")}
                  <div className="hint">
                    Without a token GitHub allows about ten searches a minute from one address. A fine-grained token with no
                    scopes is enough for public repositories.
                  </div>
                  <div className="settings-form-actions">
                    <button className="btn primary" disabled={searchBusy} onClick={() => saveSearchSettings()}>
                      {searchBusy ? "Saving…" : "Save token"}
                    </button>
                  </div>
                </div>
              </section>
            </>
          )}

          {tab === "connectors" && (
            <>
              <div className="settings-page-head">
                <div>
                  <h2>Connectors</h2>
                  <p>
                    Composio gives the agent OAuth access to hundreds of apps. Add your project API key here, then
                    manage connections on the Connectors page.
                  </p>
                </div>
                <button className="btn" onClick={() => navigate("/connectors")}>
                  <Plug size={15} /> Open connectors
                </button>
              </div>

              {connectorNotice && <div className="settings-note">{connectorNotice}</div>}
              {connectorError && <div className="connector-error">{connectorError}</div>}

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Composio API</h3>
                    <p>
                      Stored locally in <code>.mistgram/db/mistgram.sqlite</code> and sent only to Composio.
                      Create a project key in the{" "}
                      <a href="https://platform.composio.dev/" target="_blank" rel="noreferrer">
                        Composio dashboard
                      </a>
                      .
                    </p>
                  </div>
                  {connectorData?.apiKeySet && (
                    <span className="connector-key-state">
                      <Check size={13} /> Key saved
                    </span>
                  )}
                </div>
                <div className="settings-card-body">
                  <div className="settings-form-grid">
                    <div className="field">
                      <label>API key</label>
                      <input
                        type="password"
                        value={connectorKey}
                        onChange={(event) => setConnectorKey(event.target.value)}
                        placeholder={
                          connectorData?.apiKeyPreview ? `Saved: ${connectorData.apiKeyPreview}` : "comp_…"
                        }
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </div>
                    <div className="field">
                      <label>Composio user ID</label>
                      <input
                        value={connectorUserId}
                        onChange={(event) => setConnectorUserId(event.target.value)}
                        placeholder="mistgram"
                        spellCheck={false}
                      />
                    </div>
                  </div>
                  <div className="settings-form-actions connector-setup-actions">
                    {connectorData?.apiKeySet && (
                      <button
                        className="btn danger"
                        onClick={() => saveConnectorSettings({ clearKey: true })}
                        disabled={connectorBusy}
                      >
                        <Trash2 size={14} /> Remove key
                      </button>
                    )}
                    <button className="btn primary" onClick={() => saveConnectorSettings()} disabled={connectorBusy}>
                      {connectorBusy ? <Loader2 className="spin" size={14} /> : null} Save
                    </button>
                  </div>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Sub-agent access</h3>
                    <p>
                      Allow sub-agents to use connected apps. Each connector also needs its own “Sub-agents” toggle
                      on the Connectors page.
                    </p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <label className="context-toggle">
                    <input
                      type="checkbox"
                      checked={Boolean(connectorData?.subAgentAccess)}
                      onChange={(event) => saveConnectorSettings({ subAgentAccess: event.target.checked })}
                      disabled={connectorBusy || !connectorData?.apiKeySet}
                    />
                    <span>
                      <strong>Allow sub-agents to use connected apps</strong>
                      <span>The connector management tools stay restricted to the main agent.</span>
                    </span>
                  </label>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Connection status</h3>
                    <p>
                      {connectorData?.connectedCount ?? 0} of {connectorData?.total ?? 0} OAuth-compatible connectors
                      connected.
                    </p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <div className="settings-form-actions">
                    <button className="btn" onClick={() => navigate("/connectors")}>
                      <ExternalLink size={14} /> Manage connectors
                    </button>
                  </div>
                </div>
              </section>
            </>
          )}

          {tab === "mcp" && (
            <>
              <div className="settings-page-head">
                <div>
                  <h2>MCP servers</h2>
                  <p>Model Context Protocol servers add tools to the agent. Manage them on the MCP page.</p>
                </div>
              </div>

              {mcpError && <div className="connector-error">{mcpError}</div>}

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Sub-agent access</h3>
                    <p>
                      Allow sub-agents to use connected MCP servers. Each server also needs its own
                      “Allow sub-agents” toggle in its settings.
                    </p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <label className="context-toggle">
                    <input
                      type="checkbox"
                      checked={Boolean(mcpData?.settings.subAgentAccess)}
                      onChange={async (event) => {
                        const value = event.target.checked;
                        setMcpBusy(true);
                        try {
                          await api.saveMcpSettings({ subAgentAccess: value });
                          setMcpData((prev) => (prev ? { ...prev, settings: { ...prev.settings, subAgentAccess: value } } : prev));
                        } catch (err) {
                          setMcpError((err as Error).message);
                        } finally {
                          setMcpBusy(false);
                        }
                      }}
                      disabled={mcpBusy || !mcpData}
                    />
                    <span>
                      <strong>Allow sub-agents to use connected MCP servers</strong>
                      <span>
                        Connecting and managing servers stays restricted to the main agent. Connected tools are
                        shared read/write.
                      </span>
                    </span>
                  </label>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Servers</h3>
                    <p>
                      {mcpData
                        ? `${mcpData.counts.connected} of ${mcpData.counts.total} connected · ${mcpData.counts.tools} tools, ${mcpData.counts.enabledTools} enabled`
                        : "Loading…"}
                    </p>
                  </div>
                </div>
                <div className="settings-card-body">
                  {mcpData?.servers.length ? (
                    <ul className="mcp-settings-list">
                      {mcpData.servers.map((server) => (
                        <li key={server.id}>
                          <span className={`mcp-status-dot ${server.status === "connected" ? "ok" : server.status === "error" ? "bad" : "idle"}`} />
                          <span className="mcp-settings-name">{server.name}</span>
                          <span className="mcp-settings-meta">
                            {server.kind === "remote" ? "Remote" : "Local"} · {server.enabledToolCount}/
                            {server.tools.length} tools
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mcp-muted">No MCP servers connected yet.</p>
                  )}
                  <div className="settings-form-actions">
                    <button className="btn" onClick={() => navigate("/mcp")}>
                      <ExternalLink size={14} /> Manage MCP servers
                    </button>
                  </div>
                </div>
              </section>
            </>
          )}

          {tab === "acp-agents" && <AcpAgentsSettings />}
          {tab === "voice" && <VoiceSettingsPanel />}

          {tab === "acp" && (
            <>
              <div className="settings-page-head">
                <div>
                  <h2>Agent Client Protocol</h2>
                  <p>
                    Run Mistgram inside Zed, JetBrains IDEs, or any ACP client. It uses the model, keys and
                    tools you configured here.
                  </p>
                </div>
              </div>

              {acpError && <div className="connector-error">{acpError}</div>}

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Status</h3>
                    <p>
                      {acpData
                        ? acpData.ready
                          ? "An editor can connect right now."
                          : acpData.issue
                        : "Loading…"}
                    </p>
                  </div>
                  <span className={`acp-badge${acpData ? (acpData.ready ? " ok" : " warn") : ""}`}>
                    {acpData ? (acpData.ready ? "Ready" : "Needs setup") : "…"}
                  </span>
                </div>
                <div className="settings-card-body">
                  <ul className="acp-facts">
                    <li>
                      <span>Model</span>
                      <strong>
                        {acpData?.provider && acpData.model
                          ? `${acpData.provider.name} · ${acpData.model.name}`
                          : "Not selected"}
                      </strong>
                    </li>
                    <li>
                      <span>Agent</span>
                      <strong>{acpAgentInfo ? (acpAgentInfo.custom ? acpAgentInfo.name : "Default agent") : "Default agent"}</strong>
                    </li>
                    <li>
                      <span>Command</span>
                      <code>{acpData?.command ?? "npx --yes mistgram"}</code>
                    </li>
                    <li>
                      <span>Data</span>
                      <code title={acpData?.dataDir}>{acpData?.dataDir ?? "…"}</code>
                    </li>
                    <li>
                      <span>Shared config</span>
                      <code title={acpData?.configFile}>{acpData?.configFile ?? "…"}</code>
                    </li>
                  </ul>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Agent</h3>
                    <p>
                      Pick which Mistgram agent ACP sessions run. A custom agent keeps its own system prompt
                      and tool list.
                    </p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <div className="field" style={{ maxWidth: 320 }}>
                    <label>Agent for ACP</label>
                    <select
                      value={acpData?.selectedAgent ?? "default"}
                      onChange={(event) => void changeAcpAgent(event.target.value)}
                      disabled={acpBusy || !acpData}
                    >
                      {(acpData?.agents ?? [{ name: "default", description: "", custom: false }]).map((agent) => (
                        <option key={agent.name} value={agent.name}>
                          {agent.custom ? agent.name : "Default agent"}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="acp-hint">
                    {acpAgentInfo?.description || "The standard Mistgram agent with every tool."}
                  </p>
                  <div className="settings-form-actions">
                    <button className="btn" onClick={() => void syncAcpConfigFile()} disabled={acpBusy}>
                      <RefreshCw size={14} /> Rewrite config file
                    </button>
                  </div>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Connect an editor</h3>
                    <p>Paste this into your client's agent settings — it is the whole configuration.</p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <div className="acp-code-wrap">
                    <pre className="acp-code">{acpData?.editorConfigJson ?? '{\n  "agent_servers": {\n    "mistgram": {\n      "command": "npx",\n      "args": ["--yes", "mistgram"]\n    }\n  }\n}\n'}</pre>
                    <button
                      className="btn acp-copy"
                      onClick={() => void copyAcp("json", acpData?.editorConfigJson ?? "")}
                    >
                      {acpCopied === "json" ? <Check size={14} /> : <Copy size={14} />}
                      {acpCopied === "json" ? "Copied" : "Copy JSON"}
                    </button>
                  </div>
                  <ol className="acp-steps">
                    <li>Install an ACP client: Zed, or a JetBrains IDE with the ACP plugin.</li>
                    <li>Open its agent settings and paste the JSON above.</li>
                    <li>Select Mistgram and send a prompt. The first run fetches the package with npx.</li>
                  </ol>
                </div>
              </section>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Command</h3>
                    <p>Start the agent yourself to check it boots.</p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <div className="acp-command">
                    <code>{acpData?.command ?? "npx --yes mistgram"}</code>
                    <button
                      className="btn"
                      onClick={() => void copyAcp("command", acpData?.command ?? "npx --yes mistgram")}
                    >
                      {acpCopied === "command" ? <Check size={14} /> : <Copy size={14} />}
                      {acpCopied === "command" ? "Copied" : "Copy"}
                    </button>
                  </div>
                  <p className="acp-hint">
                    It speaks ACP over stdio, so it waits for an editor instead of printing a prompt. The app
                    writes <code>acp.json</code> next to your home folder so the command finds this data from
                    any project; set <code>MISTGRAM_ROOT</code> to override it.
                  </p>
                </div>
              </section>
            </>
          )}

          {tab === "data" && (
            <>
              <div className="settings-page-head">
                <div>
                  <h2>Data</h2>
                  <p>Bring a downloaded chat back into Mistgram.</p>
                </div>
              </div>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Import chat</h3>
                    <p>Choose a JSON file created by the chat menu's Download chat action.</p>
                  </div>
                  <button className="btn" onClick={() => importRef.current?.click()} disabled={importBusy}>
                    <Upload size={15} /> {importBusy ? "Importing…" : "Choose file"}
                  </button>
                </div>
                <div className="settings-card-body">
                  <input
                    ref={importRef}
                    type="file"
                    accept=".json,application/json"
                    hidden
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) void importChat(file);
                    }}
                  />
                  <div className="import-drop">
                    <FileJson size={26} />
                    <strong>{importBusy ? "Importing chat…" : "Import a downloaded chat"}</strong>
                    <span>Imports create a new chat. The original conversation is never modified.</span>
                    <button className="btn primary" onClick={() => importRef.current?.click()} disabled={importBusy}>
                      <Upload size={15} /> Choose JSON file
                    </button>
                  </div>
                  {importError && <div className="error-box">{importError}</div>}
                  {imported && (
                    <div className="import-success">
                      <Check size={16} />
                      <span>Imported “{imported.title}”.</span>
                      <button className="btn" onClick={() => navigate(`/chat/session=${imported.id}`)}>
                        Open chat
                      </button>
                    </div>
                  )}
                  <div className="hint">
                    Exports include every message, reasoning block, tool call and tool result. JSON backups can be imported on any
                    Mistgram instance.
                  </div>
                </div>
              </section>
            </>
          )}

          {tab === "about" && (
            <>
              <div className="settings-page-head">
                <div>
                  <h2>About</h2>
                  <p>Runtime details and where Mistgram keeps its data.</p>
                </div>
              </div>

              <section className="settings-card">
                <div className="settings-card-head">
                  <div>
                    <h3>Runtime</h3>
                    <p>Local-first: the agent runs on this machine and acts on your real filesystem.</p>
                  </div>
                </div>
                <div className="settings-card-body">
                  <dl className="settings-meta">
                    <div>
                      <dt>Data directory</dt>
                      <dd>{meta?.datadir ?? "—"}</dd>
                    </div>
                    <div>
                      <dt>Default workspace</dt>
                      <dd>{meta?.defaultWorkspace ?? "—"}</dd>
                    </div>
                    <div>
                      <dt>Platform</dt>
                      <dd>{meta?.platform ?? "—"}</dd>
                    </div>
                    <div>
                      <dt>Providers</dt>
                      <dd>
                        {providers.length} total · {customCount} custom
                      </dd>
                    </div>
                  </dl>
                </div>
              </section>

              <div className="settings-note">
                Mistgram talks to any OpenAI-compatible API. Keys and provider settings stay in the local database.
              </div>
            </>
          )}
        </main>
      </div>

      {pickerOpen && settings && (
        <div className="picker-overlay" onClick={() => setPickerOpen(false)}>
          <div className="picker-shell" onClick={(e) => e.stopPropagation()}>
            <WorkspacePicker
              current={settings.default_workspace ?? ""}
              onPick={(path) => void changeWorkspace(path)}
              onClose={() => setPickerOpen(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
}

