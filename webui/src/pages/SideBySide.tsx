import { useLocation, useNavigate, Navigate } from "react-router-dom";
import { ArrowLeft, ArrowLeftRight, Columns2, MessageSquare, X } from "lucide-react";
import type { SessionSummary, SettingsResponse } from "../lib/types.ts";
import { Chat } from "./Chat.tsx";

interface Props {
  sessions: SessionSummary[];
  settings: SettingsResponse | null;
  onOpenSettings: () => void;
  refreshSessions: () => void;
  refreshSettings: () => void;
}

export function SideBySide({ sessions, settings, onOpenSettings, refreshSessions, refreshSettings }: Props) {
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const left = params.get("left") ?? "";
  const right = params.get("right") ?? "";

  if (!left) return <Navigate to="/" replace />;

  const leftSession = sessions.find((session) => session.id === left);
  const rightSession = sessions.find((session) => session.id === right);
  const options = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
  const candidates = options.filter((session) => session.id !== left);

  const setSide = (side: "left" | "right", id: string) => {
    const next = new URLSearchParams(location.search);
    if (id) next.set(side, id);
    else next.delete(side);
    if (side === "left" && id && id === right) next.delete("right");
    if (side === "right" && id && id === left) return;
    const query = next.toString();
    navigate(`/side-by-side${query ? `?${query}` : ""}`, { replace: true });
  };

  const swap = () => {
    if (!right) return;
    navigate(`/side-by-side?left=${right}&right=${left}`, { replace: true });
  };

  const label = (session: SessionSummary) =>
    `${session.title || "New chat"}${session.archived ? " (archived)" : ""}`;

  return (
    <div className="side-page">
      <header className="side-topbar">
        <button className="settings-back" onClick={() => navigate(`/chat/session=${left}`)} title="Back to chat">
          <ArrowLeft size={17} />
          <span>Back</span>
        </button>
        <div className="side-heading">
          <h1>Side by side</h1>
          <p>Two chats, one workspace.</p>
        </div>
        <div className="side-selects">
          <label className="side-select-label">
            <span>Left</span>
            <select value={left} onChange={(event) => setSide("left", event.target.value)} aria-label="Left chat">
              {options.map((session) => (
                <option key={session.id} value={session.id}>
                  {label(session)}
                </option>
              ))}
            </select>
          </label>
          <button className="icon-btn" onClick={swap} disabled={!right} title="Swap sides" aria-label="Swap sides">
            <ArrowLeftRight size={16} />
          </button>
          <label className="side-select-label">
            <span>Right</span>
            <select value={right} onChange={(event) => setSide("right", event.target.value)} aria-label="Right chat">
              <option value="">Choose a chat…</option>
              {candidates.map((session) => (
                <option key={session.id} value={session.id}>
                  {label(session)}
                </option>
              ))}
            </select>
          </label>
          {right && (
            <button className="icon-btn" onClick={() => setSide("right", "")} title="Close right chat" aria-label="Close right chat">
              <X size={16} />
            </button>
          )}
        </div>
      </header>

      <div className="side-grid">
        <section className="side-pane" aria-label="Left chat">
          <Chat
            key={left}
            id={left}
            embedded
            settings={settings}
            onOpenSettings={onOpenSettings}
            refreshSessions={refreshSessions}
            refreshSettings={refreshSettings}
          />
        </section>

        <section className="side-pane" aria-label="Right chat">
          {right && rightSession ? (
            <Chat
              key={right}
              id={right}
              embedded
              settings={settings}
              onOpenSettings={onOpenSettings}
              refreshSessions={refreshSessions}
              refreshSettings={refreshSettings}
            />
          ) : (
            <div className="side-empty">
              <Columns2 size={30} />
              <strong>Choose a chat to compare</strong>
              <span>
                Pick another conversation to open beside “{leftSession?.title || "this chat"}”.
              </span>
              <div className="side-empty-list">
                {candidates.length === 0 && <div className="hint">No other chats yet. Start a new chat first.</div>}
                {candidates.map((session) => (
                  <button key={session.id} className="side-candidate" onClick={() => setSide("right", session.id)}>
                    <MessageSquare size={16} />
                    <span>{label(session)}</span>
                    <span className={`dot ${session.status}`} />
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
