import { useEffect, useReducer, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Brain, Clock, FileText, Loader2, Play, Square, X } from "lucide-react";
import { api, formatBytes } from "../lib/api.ts";
import { SessionStream } from "../lib/stream.ts";
import type { MemoryAgentRunSummary, MemoryAgentStatus } from "../lib/types.ts";
import { MessageList } from "./Messages.tsx";

interface Props {
  open: boolean;
  sessionId: string;
  onClose: () => void;
  onStatus?: (status: MemoryAgentStatus) => void;
}

function formatTime(ts: number | null | undefined): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatRelative(ts: number | null | undefined, now: number): string {
  if (!ts) return "never";
  const delta = Math.max(0, now - ts);
  if (delta < 60_000) return "just now";
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function triggerLabel(run: MemoryAgentRunSummary): string {
  return run.trigger === "manual" ? "Manual" : "Scheduled";
}

function MemoryRunLive({ run, onRefresh }: { run: MemoryAgentRunSummary; onRefresh: () => void }) {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const streamRef = useRef<SessionStream | null>(null);
  const [aborting, setAborting] = useState(false);

  useEffect(() => {
    const stream = new SessionStream({
      load: api.memoryAgentRunSnapshot,
      eventsBase: "/api/memory/agent/runs",
    });
    streamRef.current = stream;
    const unsubscribe = stream.subscribe(bump);
    void stream.open(run.id);
    return () => {
      unsubscribe();
      stream.dispose();
      streamRef.current = null;
    };
  }, [run.id]);

  const stream = streamRef.current;
  const messages = stream?.messages ?? [];
  const busy = (stream?.status ?? run.status) === "running";
  const streamingId = busy
    ? [...messages].reverse().find((message) => message.role === "assistant" && !message.done)?.id ?? null
    : null;

  const abort = async () => {
    setAborting(true);
    try {
      await api.abortMemoryAgentRun(run.id);
      onRefresh();
    } finally {
      setAborting(false);
    }
  };

  return (
    <div className="memory-run-live">
      <div className="memory-run-head">
        <div className="memory-run-head-main">
          <span className="memory-run-kicker">{triggerLabel(run)} pass</span>
          <strong>{run.report ? "Memory report" : "Building memory"}</strong>
          <span className={`dot ${stream?.status ?? run.status}`} />
          <span className="memory-run-id" title={run.id}>
            {run.id}
          </span>
        </div>
        {busy && (
          <button className="btn" onClick={() => void abort()} disabled={aborting}>
            {aborting ? <Loader2 size={14} className="spin" /> : <Square size={12} />}
            Abort
          </button>
        )}
      </div>

      <div className="memory-run-stats">
        <div>
          <span>Context</span>
          <strong>{run.inputMessages} messages</strong>
        </div>
        <div>
          <span>Model</span>
          <strong title={run.modelId ?? ""}>{run.modelId ?? "—"}</strong>
        </div>
        <div>
          <span>Started</span>
          <strong>{formatTime(run.createdAt)}</strong>
        </div>
        <div>
          <span>Finished</span>
          <strong>{busy ? "running…" : formatTime(run.updatedAt)}</strong>
        </div>
      </div>

      {run.error && <div className="error-box">{run.error}</div>}

      <div className="memory-run-thread">
        <MessageList
          messages={messages}
          streamingId={streamingId}
          busy={busy}
          loading={stream?.loading ?? true}
          onOpenSlides={() => {}}
          onOpenDesigns={() => {}}
          onOpenArtifacts={() => {}}
          onOpenAttached={() => {}}
        />
      </div>
    </div>
  );
}

/**
 * Comprehensive dashboard for the background memory agent: live countdown, recent passes,
 * the streamed run (reasoning, file tools, report) and the memory files it maintains.
 */
export function MemoryAgentDialog({ open, sessionId, onClose, onStatus }: Props) {
  const navigate = useNavigate();
  const [status, setStatus] = useState<MemoryAgentStatus | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await api.memoryAgentStatus(sessionId);
        if (cancelled) return;
        setStatus(res);
        setError(null);
        onStatusRef.current?.(res);
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [open, sessionId]);

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setSelected((current) => {
      if (current && status?.runs.some((run) => run.id === current)) return current;
      return status?.runId ?? status?.runs[0]?.id ?? null;
    });
  }, [open, status?.runId, status?.runs]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const run = status?.runs.find((value) => value.id === selected) ?? null;
  const lastRun = status?.runs[0] ?? null;
  const remaining = status?.armed && status.nextRunAt ? Math.max(0, status.nextRunAt - now) : null;
  const intervalMs = (status?.intervalMinutes ?? 15) * 60_000;
  const progress = remaining == null ? 0 : Math.min(1, Math.max(0, 1 - remaining / intervalMs));

  const nextLabel = !status
    ? "Loading…"
    : !status.enabled
      ? "Agent off"
      : status.running
        ? "Running now"
        : remaining != null
          ? formatCountdown(remaining)
          : "Waiting for input";

  const refresh = async () => {
    try {
      const res = await api.memoryAgentStatus(sessionId);
      setStatus(res);
      onStatusRef.current?.(res);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const runNow = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.runMemoryAgent(sessionId);
      setStatus(res.status);
      onStatusRef.current?.(res.status);
      if (res.run) setSelected(res.run.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="memory-agent-overlay" onClick={onClose}>
      <div
        className="memory-agent-dialog"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-label="Memory agent"
      >
        <header className="memory-agent-head">
          <div className="memory-agent-title">
            <Brain size={17} />
            <span>Memory agent</span>
            <span className={`badge ${status?.enabled ? "ok" : "warn"}`}>
              {status?.enabled ? "on" : "off"}
            </span>
            {status?.running && <span className="memory-agent-live-pill">building</span>}
          </div>
          <div className="memory-agent-head-actions">
            <button
              className="btn"
              onClick={() => void runNow()}
              disabled={busy || !status?.enabled || status?.running}
              title={status?.enabled ? "Run a memory pass now" : "Turn the memory agent on in Settings → Memory"}
            >
              {busy ? <Loader2 size={14} className="spin" /> : <Play size={13} />}
              Run now
            </button>
            <button className="icon-btn" onClick={onClose} title="Close" aria-label="Close memory agent">
              <X size={16} />
            </button>
          </div>
        </header>

        {error && <div className="error-box memory-agent-error">{error}</div>}

        <div className="memory-agent-dashboard">
          <div className="memory-agent-stat">
            <span>Next pass</span>
            <strong className={remaining != null ? "countdown" : ""}>{nextLabel}</strong>
            <div className="memory-agent-meter" aria-hidden="true">
              <span style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
          </div>
          <div className="memory-agent-stat">
            <span>Interval</span>
            <strong>{status ? `Every ${status.intervalMinutes} min` : "—"}</strong>
            <small>from the last user message</small>
          </div>
          <div className="memory-agent-stat">
            <span>Last pass</span>
            <strong>{formatRelative(status?.lastRunAt, now)}</strong>
            <small>
              {lastRun
                ? `${triggerLabel(lastRun)} · ${lastRun.status} · ${lastRun.inputMessages} messages`
                : "No pass yet"}
            </small>
          </div>
          <div className="memory-agent-stat">
            <span>Model</span>
            <strong title={status?.modelId ?? ""}>{status?.modelId ?? "—"}</strong>
            <small>same provider and settings as the main agent</small>
          </div>
          <div className="memory-agent-stat">
            <span>Memory files</span>
            <strong>{status?.files.length ?? 0}</strong>
            <small>{status?.runs.length ?? 0} passes in this chat</small>
          </div>
        </div>

        <div className="memory-agent-files">
          <div className="memory-agent-files-head">
            <FileText size={13} />
            <span>Memory store</span>
            <code title={status?.memoryDir ?? ""}>{status?.memoryDir ?? "—"}</code>
            <button className="btn ghost" onClick={() => navigate("/memory")}>
              Open memory
            </button>
          </div>
          <div className="memory-agent-file-list">
            {(status?.files ?? []).map((file) => (
              <span key={file.filename} className="memory-agent-file" title={file.description}>
                <strong>{file.filename}</strong>
                <em>{formatBytes(file.size)}</em>
                <em>{formatRelative(file.updatedAt, now)}</em>
              </span>
            ))}
            {status && status.files.length === 0 && <span className="asset-empty">No memory files yet.</span>}
          </div>
        </div>

        {status && !status.enabled && (
          <div className="memory-agent-off">
            The memory agent is off. Turn it on in Settings → Memory to let it build memory automatically.
          </div>
        )}

        <div className="memory-agent-body">
          <aside className="memory-agent-run-list" aria-label="Memory passes">
            {!status && <div className="asset-empty">Loading memory agent…</div>}
            {status && status.runs.length === 0 && (
              <div className="asset-empty">
                No passes yet. The agent starts after {status.intervalMinutes} minutes without a new message in this
                chat, or when you press Run now.
              </div>
            )}
            {(status?.runs ?? []).map((value) => (
              <button
                key={value.id}
                type="button"
                className={`memory-agent-run-item${value.id === selected ? " active" : ""}`}
                onClick={() => setSelected(value.id)}
              >
                <span className="memory-agent-run-top">
                  <span className="memory-agent-run-trigger">
                    <Clock size={11} />
                    {triggerLabel(value)}
                  </span>
                  <span className={`dot ${value.status}`} />
                </span>
                <span className="memory-agent-run-meta">
                  {formatTime(value.createdAt)} · {value.inputMessages} messages
                </span>
                <span className="memory-agent-run-report">
                  {value.error ?? value.report ?? "Waiting for the report…"}
                </span>
              </button>
            ))}
          </aside>

          <section className="memory-agent-detail">
            {run ? (
              <MemoryRunLive key={run.id} run={run} onRefresh={() => void refresh()} />
            ) : (
              <div className="asset-empty">
                Select a pass to watch the memory agent read the main agent's context, edit memory files and stream its
                reasoning.
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
