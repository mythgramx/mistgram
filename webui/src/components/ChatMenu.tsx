import { useEffect, useRef, useState } from "react";
import type { SessionSummary } from "../lib/types.ts";
import { Check, Copy, Pencil, Pin, Trash2, X } from "lucide-react";

interface Props {
  session: SessionSummary;
  pinned: boolean;
  providerName?: string | null;
  top: number;
  left: number;
  onClose: () => void;
  onRename: (title: string) => Promise<void>;
  onTogglePin: () => Promise<void>;
  onDelete: () => void;
}

function formatDate(ts: number): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function formatCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, []);

  const copy = () => {
    if (!navigator.clipboard) return;
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopied(true);
        if (timer.current) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1400);
      })
      .catch(() => {});
  };

  return (
    <button
      type="button"
      className="chat-menu-copy"
      onClick={(event) => {
        event.stopPropagation();
        copy();
      }}
      title={`Copy ${label}`}
      aria-label={`Copy ${label}`}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

export function ChatMenu({ session, pinned, providerName, top, left, onClose, onRename, onTogglePin, onDelete }: Props) {
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(session.title || "New chat");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!renaming) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [renaming]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (renaming) {
        setRenaming(false);
        setTitle(session.title || "New chat");
        setError(null);
      } else {
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [renaming, session.title]);

  useEffect(() => {
    const close = (event: MouseEvent) => {
      if ((event.target as HTMLElement).closest(".chat-menu")) return;
      onCloseRef.current();
    };
    // Capture phase so a child that stops propagation (the prompt box) cannot keep the menu open.
    window.addEventListener("click", close, true);
    return () => window.removeEventListener("click", close, true);
  }, []);

  const saveRename = async () => {
    const next = title.trim();
    if (!next) {
      setError("Title cannot be empty.");
      return;
    }
    if (next === (session.title || "New chat")) {
      setRenaming(false);
      setError(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onRename(next);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const togglePin = async () => {
    setError(null);
    try {
      await onTogglePin();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const status = session.status ? session.status[0].toUpperCase() + session.status.slice(1) : "—";
  const model = session.modelId ?? "Not set";
  const tokens = `${formatCount(session.totalTokens)}${session.contextWindow ? ` / ${formatCount(session.contextWindow)}` : ""}`;

  return (
    <div
      className="chat-menu"
      style={{ top, left, maxHeight: `calc(100vh - ${top}px - 12px)` }}
      role="dialog"
      aria-label="Chat details and options"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="chat-menu-head">
        <div className="chat-menu-heading">
          <span className="chat-menu-eyebrow">Chat details</span>
          {renaming ? (
            <input
              ref={inputRef}
              className="chat-menu-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void saveRename();
                }
              }}
              disabled={busy}
            />
          ) : (
            <div className="chat-menu-title" title={session.title || "New chat"}>
              {session.title || "New chat"}
            </div>
          )}
        </div>
        <button className="chat-menu-close" onClick={onClose} title="Close" aria-label="Close">
          <X size={16} />
        </button>
      </div>

      {renaming ? (
        <>
          <p className="chat-menu-hint">Enter a new name for this chat.</p>
          <div className="chat-menu-rename-actions">
            <button
              className="btn"
              onClick={() => {
                setRenaming(false);
                setTitle(session.title || "New chat");
                setError(null);
              }}
              disabled={busy}
            >
              Cancel
            </button>
            <button className="btn primary" onClick={() => void saveRename()} disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="chat-menu-statusline">
            <span className={`chat-menu-status ${session.status ?? ""}`}>
              <span className={`dot ${session.status ?? ""}`} />
              {status}
            </span>
            <span className="chat-menu-id" title={session.id}>
              #{session.id.slice(0, 8)}
            </span>
          </div>

          <div className="chat-menu-details">
            <div className="chat-menu-row with-action">
              <span className="chat-menu-label">Workspace</span>
              <span className="chat-menu-value mono" title={session.workspace}>
                {session.workspace}
              </span>
              <CopyButton value={session.workspace} label="workspace path" />
            </div>
            {providerName && (
              <div className="chat-menu-row">
                <span className="chat-menu-label">Provider</span>
                <span className="chat-menu-value" title={providerName}>
                  {providerName}
                </span>
              </div>
            )}
            <div className="chat-menu-row with-action">
              <span className="chat-menu-label">Model</span>
              <span className="chat-menu-value mono" title={model}>
                {model}
              </span>
              <CopyButton value={model} label="model" />
            </div>
            <div className="chat-menu-row">
              <span className="chat-menu-label">Created</span>
              <span className="chat-menu-value">{formatDate(session.createdAt)}</span>
            </div>
            <div className="chat-menu-row">
              <span className="chat-menu-label">Updated</span>
              <span className="chat-menu-value">{formatDate(session.updatedAt)}</span>
            </div>
            <div className="chat-menu-row">
              <span className="chat-menu-label">Tokens</span>
              <span className="chat-menu-value">{tokens}</span>
            </div>
          </div>

          <div className="chat-menu-divider" />

          <div className="chat-menu-actions">
            <button
              className="chat-menu-item"
              onClick={() => {
                setRenaming(true);
                setError(null);
              }}
            >
              <Pencil size={16} /> Rename
            </button>
            <button className="chat-menu-item" onClick={() => void togglePin()}>
              <Pin size={16} /> {pinned ? "Unpin" : "Pin"}
            </button>
            <button className="chat-menu-item danger" onClick={onDelete}>
              <Trash2 size={16} /> Delete
            </button>
          </div>
        </>
      )}

      {error && <div className="chat-menu-error">{error}</div>}
    </div>
  );
}
