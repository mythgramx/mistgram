import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Archive as ArchiveIcon, ArrowLeft, ArchiveRestore, MessageSquare } from "lucide-react";
import { api, formatTokens } from "../lib/api.ts";
import type { SessionSummary } from "../lib/types.ts";

interface Props {
  sessions: SessionSummary[];
  refreshSessions: () => void;
}

function timeAgo(ts: number): string {
  const seconds = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function ArchivePage({ sessions, refreshSessions }: Props) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const archived = useMemo(
    () => sessions.filter((session) => session.archived).sort((a, b) => b.updatedAt - a.updatedAt),
    [sessions],
  );

  const unarchive = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await api.setArchived(id, false);
      refreshSessions();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="archive-page">
      <header className="settings-topbar">
        <button className="settings-back" onClick={() => navigate(-1)} title="Back">
          <ArrowLeft size={17} />
          <span>Back</span>
        </button>
        <div className="settings-heading">
          <h1>Archive</h1>
          <p>Chats you archived. Unarchive one to bring it back to the sidebar.</p>
        </div>
        <span className="archive-count">
          <ArchiveIcon size={15} /> {archived.length}
        </span>
      </header>

      <main className="archive-main">
        <div className="archive-inner">
          {error && <div className="error-box">{error}</div>}
          {archived.length === 0 && (
            <div className="archive-empty">
              <ArchiveIcon size={28} />
              <strong>No archived chats</strong>
              <span>Archive a chat from its three-dot menu to keep it out of the sidebar.</span>
            </div>
          )}
          {archived.map((session) => (
            <div
              className="archive-item"
              key={session.id}
              role="button"
              tabIndex={0}
              onClick={() => navigate(`/chat/session=${session.id}`)}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  navigate(`/chat/session=${session.id}`);
                }
              }}
              title={session.title}
            >
              <span className="archive-icon">
                <MessageSquare size={17} />
              </span>
              <span className="archive-body">
                <span className="archive-title">{session.title || "New chat"}</span>
                <span className="archive-meta">
                  <span className={`dot ${session.status}`} /> {session.status} · {timeAgo(session.updatedAt)} ·{" "}
                  {formatTokens(session.totalTokens)} tokens
                </span>
              </span>
              <button
                className="btn archive-restore"
                onClick={(event) => {
                  event.stopPropagation();
                  void unarchive(session.id);
                }}
                disabled={busy === session.id}
              >
                <ArchiveRestore size={15} /> {busy === session.id ? "Restoring…" : "Unarchive"}
              </button>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
