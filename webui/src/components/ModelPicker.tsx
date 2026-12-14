import { useEffect, useMemo, useState } from "react";
import { api, formatTokens } from "../lib/api.ts";
import type { ModelInfo } from "../lib/types.ts";
import { Check, Search, X } from "lucide-react";

interface Props {
  providerId: string | null;
  providerName?: string | null;
  currentModelId: string | null;
  onPick: (modelId: string) => void;
  onClose: () => void;
  onManage: () => void;
}

export function ModelPicker({ providerId, providerName, currentModelId, onPick, onClose, onManage }: Props) {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!providerId) {
      setModels([]);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .models(providerId)
      .then((res) => {
        if (!cancelled) setModels(res.models);
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [providerId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return models;
    return models.filter((m) => m.id.toLowerCase().includes(q) || (m.name ?? "").toLowerCase().includes(q));
  }, [models, query]);

  return (
    <div className="model-picker">
      <div className="model-picker-head">
        <div>
          <div className="model-picker-title">Models</div>
          <div className="model-picker-sub">{providerName || providerId || "No provider selected"}</div>
        </div>
        <button className="icon-btn" onClick={onClose} title="Close">
          <X size={16} />
        </button>
      </div>

      <div className="search">
        <Search size={16} />
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search models…" />
      </div>

      <div className="model-list model-picker-list">
        {!providerId ? (
          <div className="empty">Choose a provider in Settings → Models first.</div>
        ) : loading ? (
          <div className="empty">Loading models…</div>
        ) : error ? (
          <div className="error-box">{error}</div>
        ) : filtered.length === 0 ? (
          <div className="empty">
            {models.length ? `No models match “${query}”.` : "No models found. Fetch or add models in Settings."}
          </div>
        ) : (
          filtered.map((model) => {
            const incomplete = model.contextWindow == null || model.maxOutput == null || model.vision == null;
            const selected = model.id === currentModelId;
            return (
              <button
                key={model.id}
                className={`model-row${selected ? " selected" : ""}${incomplete ? " incomplete" : ""}`}
                title={
                  incomplete
                    ? "Set context limit, output limit, and vision support in Settings before selecting this model"
                    : model.id
                }
                onClick={() => {
                  if (!incomplete) onPick(model.id);
                }}
              >
                <span className="model-id">{model.name || model.id}</span>
                <span className="model-meta">
                  {incomplete ? <span className="badge warn">metadata</span> : null}
                  {model.contextWindow ? <span>{formatTokens(model.contextWindow)} ctx</span> : null}
                  {model.maxOutput ? <span>{formatTokens(model.maxOutput)} out</span> : null}
                  {model.vision ? <span>vision</span> : null}
                </span>
                {selected && <Check size={15} />}
              </button>
            );
          })
        )}
      </div>

      <div className="model-picker-footer">
        <button className="btn" onClick={onManage}>
          Manage models
        </button>
      </div>
    </div>
  );
}
