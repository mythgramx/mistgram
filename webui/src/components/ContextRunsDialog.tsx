import { useEffect, useReducer, useRef, useState } from "react";
import { Gauge, Loader2, Square, X } from "lucide-react";
import { api, formatTokens } from "../lib/api.ts";
import { SessionStream } from "../lib/stream.ts";
import type { ContextRunSummary } from "../lib/types.ts";
import { MessageList } from "./Messages.tsx";

interface Props {
  open: boolean;
  runs: ContextRunSummary[];
  onClose: () => void;
  onRefresh: () => void;
}

function formatTime(ts: number): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function parentLabel(run: ContextRunSummary): string {
  return run.parentKind === "subagent" ? "Sub-agent" : "Main agent";
}

function ContextRunLive({ run, onRefresh }: { run: ContextRunSummary; onRefresh: () => void }) {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const streamRef = useRef<SessionStream | null>(null);
  const [aborting, setAborting] = useState(false);

  useEffect(() => {
    const stream = new SessionStream({
      load: api.contextRunSnapshot,
      eventsBase: "/api/context/runs",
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
      await api.abortContextRun(run.id);
      onRefresh();
    } finally {
      setAborting(false);
    }
  };

  return (
    <div className="context-run-live">
      <div className="context-run-head">
        <div className="context-run-head-main">
          <span className="context-run-kicker">{parentLabel(run)}</span>
          <strong>{run.method === "compaction" ? "Context compaction" : run.method}</strong>
          <span className={`dot ${stream?.status ?? run.status}`} />
          <span className="context-run-id" title={run.id}>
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

      <div className="context-run-stats">
        <div>
          <span>Before</span>
          <strong>{formatTokens(run.inputTokens)}</strong>
        </div>
        <div>
          <span>Summary</span>
          <strong>{formatTokens(run.summaryTokens)}</strong>
        </div>
        <div>
          <span>Messages</span>
          <strong>
            {run.messagesBefore} → {run.messagesAfter || "—"}
          </strong>
        </div>
        <div>
          <span>Model</span>
          <strong title={run.modelId ?? ""}>{run.modelId ?? "—"}</strong>
        </div>
        <div>
          <span>Started</span>
          <strong>{formatTime(run.createdAt)}</strong>
        </div>
      </div>

      {run.error && <div className="error-box">{run.error}</div>}

      <div className="context-run-thread">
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

export function ContextRunsDialog({ open, runs, onClose, onRefresh }: Props) {
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSelected((current) => {
      if (current && runs.some((run) => run.id === current)) return current;
      return runs[0]?.id ?? null;
    });
  }, [open, runs]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const run = runs.find((value) => value.id === selected) ?? null;

  return (
    <div className="context-overlay" onClick={onClose}>
      <div className="context-dialog" onClick={(event) => event.stopPropagation()} role="dialog" aria-label="Context management runs">
        <header className="context-dialog-head">
          <div className="context-dialog-title">
            <Gauge size={17} />
            <span>Context management</span>
            <span className="artifact-count">{runs.length}</span>
          </div>
          <button className="icon-btn" onClick={onClose} title="Close" aria-label="Close context runs">
            <X size={16} />
          </button>
        </header>

        <div className="context-dialog-body">
          <aside className="context-run-list" aria-label="Context runs">
            {runs.length === 0 && (
              <div className="asset-empty">
                No context runs in this chat yet. Mistgram creates one when the context crosses the compaction threshold.
              </div>
            )}
            {runs.map((value) => (
              <button
                key={value.id}
                type="button"
                className={`context-run-item${value.id === selected ? " active" : ""}`}
                onClick={() => setSelected(value.id)}
              >
                <span className="context-run-item-top">
                  <span className="context-run-item-method">
                    {value.method === "compaction" ? "Compaction" : value.method}
                  </span>
                  <span className={`dot ${value.status}`} />
                </span>
                <span className="context-run-item-meta">
                  {parentLabel(value)} · {formatTime(value.createdAt)}
                </span>
                <span className="context-run-item-tokens">
                  {formatTokens(value.inputTokens)} → {formatTokens(value.summaryTokens)}
                </span>
              </button>
            ))}
          </aside>

          <section className="context-run-detail">
            {run ? (
              <ContextRunLive key={run.id} run={run} onRefresh={onRefresh} />
            ) : (
              <div className="asset-empty">
                Select a context run to see the summary agent's reasoning and output stream.
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
