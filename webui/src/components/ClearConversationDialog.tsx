import { useEffect, useMemo, useState } from "react";
import { Eraser, Trash2, X } from "lucide-react";
import type { MessageView } from "../lib/types.ts";

interface Props {
  open: boolean;
  messages: MessageView[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onClear: (all: boolean, turnIds: string[]) => void;
  /** Team chats keep one conversation per agent, so only a full clear is offered. */
  single?: boolean;
}

interface ClearTurn {
  id: string;
  user?: MessageView;
  assistants: MessageView[];
}

function preview(value: string, max = 130): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function ClearConversationDialog({ open, messages, busy, error, onClose, onClear, single = false }: Props) {
  const turns = useMemo(() => {
    const out: ClearTurn[] = [];
    for (const message of messages) {
      if (message.superseded) continue;
      if (message.role === "user") {
        out.push({ id: message.id, user: message, assistants: [] });
        continue;
      }
      const last = out[out.length - 1];
      if (last) last.assistants.push(message);
      else out.push({ id: message.id, assistants: [message] });
    }
    return out;
  }, [messages]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmAll, setConfirmAll] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelected(new Set());
    setConfirmAll(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const toggle = (id: string) => {
    setConfirmAll(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="confirm-overlay" onClick={() => !busy && onClose()}>
      <div className="confirm-dialog clear-dialog" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="Clear conversation">
        <div className="details-head">
          <div>
            <div className="confirm-title">Clear conversation</div>
            <div className="details-subtitle">Remove every turn, or only the ones you select. This cannot be undone.</div>
          </div>
          <button className="icon-btn" onClick={onClose} disabled={busy} title="Close" aria-label="Close">
            <X size={16} />
          </button>
        </div>

        {single ? (
          <div className="clear-empty">Clears every message in this agent's conversation. This cannot be undone.</div>
        ) : turns.length === 0 ? (
          <div className="clear-empty">This chat has no messages to clear.</div>
        ) : (
          <div className="clear-list">
            {turns.map((turn, index) => {
              const userText = turn.user?.text ?? "";
              const assistantText = turn.assistants.map((message) => message.text).join("\n\n");
              return (
                <label className={`clear-turn${selected.has(turn.id) ? " selected" : ""}`} key={turn.id}>
                  <input
                    type="checkbox"
                    checked={selected.has(turn.id)}
                    onChange={() => toggle(turn.id)}
                    disabled={busy}
                  />
                  <span className="clear-turn-body">
                    <span className="clear-turn-label">Turn {index + 1}</span>
                    {userText && <span className="clear-turn-text"><strong>You:</strong> {preview(userText)}</span>}
                    {assistantText && <span className="clear-turn-text"><strong>Mistgram:</strong> {preview(assistantText)}</span>}
                    {!userText && !assistantText && <span className="clear-turn-text">Empty turn</span>}
                  </span>
                </label>
              );
            })}
          </div>
        )}

        {error && <div className="error-box">{error}</div>}

        <div className="details-actions clear-actions">
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          {!single && (
            <button
              className="btn"
              onClick={() => onClear(false, [...selected])}
              disabled={busy || selected.size === 0}
            >
              <Eraser size={15} /> Clear selected ({selected.size})
            </button>
          )}
          <button
            className={`btn danger${confirmAll ? " confirming" : ""}`}
            onClick={() => {
              if (!confirmAll) {
                setConfirmAll(true);
                return;
              }
              onClear(true, []);
            }}
            disabled={busy || (!single && turns.length === 0)}
          >
            <Trash2 size={15} /> {confirmAll ? "Click again to confirm" : "Clear entire chat"}
          </button>
        </div>
      </div>
    </div>
  );
}
