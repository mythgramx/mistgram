import { useEffect, useId, useRef, useState } from "react";
import { formatTokens } from "../lib/api.ts";
import type { ContextLast } from "../lib/types.ts";
import { Gauge } from "lucide-react";

interface Props {
  /** Provider-reported prompt tokens for the latest request. */
  used: number;
  /** Estimated tokens in the current request (system + tools + conversation). */
  contextTokens: number;
  completion: number;
  total: number;
  contextWindow: number | null;
  modelId: string | null;
  providerName: string | null;
  workspace: string;
  messageCount: number;
  toolCallCount: number;
  contextMethod: "off" | "sliding" | "compaction";
  contextThreshold: number | null;
  contextBusy: boolean;
  contextAction: "compaction" | "sliding" | null;
  contextLast: ContextLast | null;
}

function exact(value: number): string {
  return value.toLocaleString("en-US");
}

function Metric({ label, value, title }: { label: string; value: string; title: string }) {
  return (
    <div className="ctx-metric" title={title}>
      <span className="ctx-metric-label">{label}</span>
      <span className="ctx-metric-value">{value}</span>
    </div>
  );
}

function Row({ label, value, mono, title }: { label: string; value: string; mono?: boolean; title?: string }) {
  return (
    <div className="ctx-row">
      <span className="ctx-row-label">{label}</span>
      <span className={`ctx-row-value${mono ? " mono" : ""}`} title={title}>
        {value}
      </span>
    </div>
  );
}

export function ContextDashboard({
  used,
  contextTokens,
  completion,
  total,
  contextWindow,
  modelId,
  providerName,
  workspace,
  messageCount,
  toolCallCount,
  contextMethod,
  contextThreshold,
  contextBusy,
  contextAction,
  contextLast,
}: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const current = Math.max(0, contextTokens);
  const hasEstimate = current > 0 || contextLast != null;
  const windowSize = contextWindow && contextWindow > 0 ? contextWindow : null;
  const pct = windowSize ? Math.min(100, (current / windowSize) * 100) : 0;
  const overBudget = Boolean(windowSize && current > windowSize);
  const pctLabel = hasEstimate ? (overBudget ? ">100%" : pct > 0 && pct < 1 ? "<1%" : `${Math.round(pct)}%`) : "—";
  const trigger = contextThreshold;
  const tone = contextBusy
    ? "warn"
    : trigger != null
      ? pct >= trigger
        ? "danger"
        : pct >= Math.max(1, trigger - 10)
          ? "warn"
          : "normal"
      : pct >= 85
        ? "danger"
        : pct >= 60
          ? "warn"
          : "normal";
  const remaining = windowSize && hasEstimate ? Math.max(0, windowSize - current) : null;
  const providerPct = windowSize && used > 0 ? Math.min(100, (used / windowSize) * 100) : null;
  const policy =
    contextMethod === "off"
      ? "Off"
      : contextMethod === "compaction"
        ? `Compaction at ${contextThreshold ?? 90}%`
        : `Sliding at ${contextThreshold ?? 99}%`;
  const busyLabel = contextAction === "sliding" ? "Sliding context…" : "Compacting context…";
  const lastWindow = contextLast?.window && contextLast.window > 0 ? contextLast.window : windowSize;
  const lastBeforePct =
    contextLast && lastWindow ? Math.round((contextLast.beforeTokens / lastWindow) * 100) : null;
  const lastAfterPct =
    contextLast && lastWindow ? Math.round((contextLast.afterTokens / lastWindow) * 100) : null;
  const lastPctLabel = lastBeforePct != null && lastAfterPct != null ? `${lastBeforePct}%→${lastAfterPct}%` : null;
  const lastTokens = contextLast
    ? `${formatTokens(contextLast.beforeTokens)} → ${formatTokens(contextLast.afterTokens)}`
    : "—";
  const lastLabel = contextLast
    ? `${contextLast.action === "compaction" ? "Compacted" : "Slid"} ${lastTokens}${lastPctLabel ? ` · ${lastPctLabel}` : ""}`
    : "—";
  const circumference = 2 * Math.PI * 28;
  const dashOffset = circumference * (1 - pct / 100);

  return (
    <div className="ctx-widget" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className={`ctx-trigger${open ? " open" : ""}`}
        title="Context dashboard"
        aria-label="Context dashboard"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <Gauge size={19} />
      </button>

      {open && (
        <div className="ctx-pop" id={popId} role="dialog" aria-label="Context dashboard">
          <div className="ctx-pop-head">
            <div>
              <div className="ctx-eyebrow">Context</div>
              <div className="ctx-pop-title">Context dashboard</div>
            </div>
            <span className={`ctx-badge ${tone}`}>
              {contextBusy ? busyLabel : windowSize ? (hasEstimate ? `${pctLabel} used` : "No estimate yet") : "Window unknown"}
            </span>
          </div>

          <div className="ctx-hero">
            <div className="ctx-ring">
              <svg width="76" height="76" viewBox="0 0 76 76" aria-hidden="true">
                <circle className="ctx-ring-track" cx="38" cy="38" r="28" />
                <circle
                  className={`ctx-ring-fill ${tone}`}
                  cx="38"
                  cy="38"
                  r="28"
                  strokeDasharray={circumference}
                  strokeDashoffset={dashOffset}
                />
              </svg>
              <div className="ctx-ring-label">
                <strong>{hasEstimate ? pctLabel : "—"}</strong>
                <span>{contextBusy ? "working" : "used"}</span>
              </div>
            </div>
            <div className="ctx-hero-copy">
              <div className="ctx-hero-label">Context window</div>
              <div className="ctx-hero-value" title={`${exact(current)} / ${windowSize ? exact(windowSize) : "—"}`}>
                {formatTokens(current)}
                <span> / {windowSize ? formatTokens(windowSize) : "—"}</span>
              </div>
              <div className="ctx-hero-note">
                {contextBusy
                  ? busyLabel
                  : !hasEstimate
                    ? "Waiting for the first request estimate"
                    : contextLast
                      ? `Last ${contextLast.action}: ${lastTokens}${lastPctLabel ? ` (${lastPctLabel})` : ""}`
                      : remaining === null
                        ? "Context window not reported"
                        : `${formatTokens(remaining)} tokens left`}
              </div>
              <div className="ctx-hero-bar" aria-hidden="true">
                <span className={`ctx-hero-fill ${tone}`} style={{ width: `${pct}%` }} />
                {trigger != null && windowSize ? (
                  <span
                    className="ctx-hero-threshold"
                    style={{ left: `${Math.min(100, Math.max(0, trigger))}%` }}
                    title={`${contextMethod === "sliding" ? "Sliding" : "Compaction"} threshold: ${trigger}%`}
                  />
                ) : null}
              </div>
            </div>
          </div>

          <div className="ctx-section">
            <div className="ctx-section-title">Tokens</div>
            <div className="ctx-metrics">
              <Metric
                label="Context"
                value={hasEstimate ? formatTokens(current) : "—"}
                title={
                  hasEstimate
                    ? `${exact(current)} estimated tokens in the current request`
                    : "The estimate appears before the first model request"
                }
              />
              <Metric label="Completion" value={formatTokens(completion)} title={`${exact(completion)} completion tokens`} />
              <Metric label="Total" value={formatTokens(total)} title={`${exact(total)} tokens processed in this session`} />
              <Metric
                label="Remaining"
                value={remaining === null ? "—" : formatTokens(remaining)}
                title={remaining === null ? "Context window not reported" : `${exact(remaining)} tokens remaining`}
              />
            </div>
          </div>

          <div className="ctx-section">
            <div className="ctx-section-title">Session</div>
            <div className="ctx-rows">
              <Row label="Model" value={modelId || "Not selected"} mono title={modelId ?? undefined} />
              <Row label="Provider" value={providerName || "—"} />
              <Row label="Workspace" value={workspace || "—"} mono title={workspace || undefined} />
              <Row label="Conversation" value={`${messageCount} messages · ${toolCallCount} tool calls`} />
              <Row
                label="Window"
                value={windowSize ? `${exact(windowSize)} tokens` : "Not reported"}
                title={windowSize ? "Context window configured for this model" : "Set the model context limit in Settings → Models"}
              />
              <Row
                label="Threshold"
                value={
                  trigger == null
                    ? "Off"
                    : windowSize
                      ? `${trigger}% · ${formatTokens(Math.round((windowSize * trigger) / 100))}`
                      : `${trigger}%`
                }
                title="The request estimate must reach this share of the window before management runs"
              />
              <Row
                label="Provider prompt"
                value={
                  used > 0
                    ? `${formatTokens(used)}${providerPct == null ? "" : ` · ${Math.round(providerPct)}%`}`
                    : "—"
                }
                title={used > 0 ? `${exact(used)} prompt tokens reported by the provider` : "The provider did not report usage"}
              />
              <Row label="Last action" value={lastLabel} title="The most recent context-management pass" />
              <Row label="Policy" value={policy} />
            </div>
          </div>

          <div className="ctx-foot">
            The ring uses Mistgram's request estimate (system prompt + tools + conversation), the same value that triggers
            management. The provider prompt is the model's last reported prompt.
          </div>
        </div>
      )}
    </div>
  );
}
