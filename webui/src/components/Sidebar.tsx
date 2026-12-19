import { useEffect, useState, type MouseEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { SessionSummary, SettingsResponse } from "../lib/types.ts";
import { api } from "../lib/api.ts";
import { useResizable, SIDEBAR_WIDTH_DEFAULTS, SIDEBAR_WIDTH_KEYS } from "../lib/useResizable.ts";
import { ChatMenu } from "./ChatMenu.tsx";
import { Archive, BookOpen, Bot, Boxes, Brain, CalendarClock, Ellipsis, House, MessageSquare, MessagesSquare, Palette, PanelLeft, Pin, Plug, Plus, Presentation, Settings, Sparkles, UserRound, Users, X } from "lucide-react";
import { McpIcon } from "./McpIcon.tsx";
import { Logo } from "./Logo.tsx";

interface Props {
  sessions: SessionSummary[];
  settings: SettingsResponse | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNewChat: () => void;
  onOpenSettings: () => void;
  refreshSessions: () => void;
  refreshSettings: () => void;
}

function timeAgo(ts: number): string {
  const seconds = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

export function Sidebar({ sessions, settings, open, onOpenChange, onNewChat, onOpenSettings, refreshSessions, refreshSettings }: Props) {
  const navigate = useNavigate();
  const location = useLocation();
  const setOpen = onOpenChange;
  const [pendingDelete, setPendingDelete] = useState<SessionSummary | null>(null);
  const [chatMenu, setChatMenu] = useState<{ session: SessionSummary; top: number; left: number } | null>(null);
  const [, setNow] = useState(Date.now());
  const { width: railWidth, custom: railCustom, resizing, handleProps: resizeHandleProps } = useResizable({
    storageKey: SIDEBAR_WIDTH_KEYS.global,
    defaultWidth: SIDEBAR_WIDTH_DEFAULTS.global,
    minWidth: 220,
    maxWidth: 520,
    edge: "left",
    label: "Resize sidebar",
  });

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !chatMenu) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, chatMenu]);

  useEffect(() => {
    if (!open) setChatMenu(null);
  }, [open]);

  const activeId = location.pathname.startsWith("/chat/session=")
    ? location.pathname.slice("/chat/session=".length).split("/")[0]
    : null;

  const pinnedIds = settings?.settings.pinned_sessions ?? [];
  const activeSessions = sessions.filter((session) => !session.archived);
  const orderedSessions = [...activeSessions].sort((a, b) => {
    const ap = pinnedIds.includes(a.id) ? 1 : 0;
    const bp = pinnedIds.includes(b.id) ? 1 : 0;
    if (ap !== bp) return bp - ap;
    return b.updatedAt - a.updatedAt;
  });

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const yesterdayStart = new Date(todayStart);
  yesterdayStart.setDate(todayStart.getDate() - 1);
  const pinnedSessions = orderedSessions.filter((session) => pinnedIds.includes(session.id));
  const recentSessions = orderedSessions.filter((session) => !pinnedIds.includes(session.id));
  const groups = [
    { key: "pinned", label: "Pinned", sessions: pinnedSessions },
    {
      key: "today",
      label: "Today",
      sessions: recentSessions.filter((session) => session.updatedAt >= todayStart.getTime()),
    },
    {
      key: "yesterday",
      label: "Yesterday",
      sessions: recentSessions.filter(
        (session) => session.updatedAt >= yesterdayStart.getTime() && session.updatedAt < todayStart.getTime(),
      ),
    },
    {
      key: "older",
      label: "Older",
      sessions: recentSessions.filter((session) => session.updatedAt < yesterdayStart.getTime()),
    },
  ].filter((group) => group.sessions.length > 0);

  const togglePin = async (session: SessionSummary) => {
    const next = pinnedIds.includes(session.id)
      ? pinnedIds.filter((id) => id !== session.id)
      : [...pinnedIds, session.id];
    await api.saveSettings({ pinned_sessions: next });
    refreshSettings();
  };

  const rename = async (id: string, title: string) => {
    await api.rename(id, title);
    refreshSessions();
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    const id = pendingDelete.id;
    setPendingDelete(null);
    await api.remove(id);
    if (pinnedIds.includes(id)) {
      await api.saveSettings({ pinned_sessions: pinnedIds.filter((x) => x !== id) }).catch(() => {});
      refreshSettings();
    }
    refreshSessions();
    if (activeId === id) navigate("/");
  };

  const onRailClick = (event: MouseEvent<HTMLElement>) => {
    if (open) return;
    if ((event.target as HTMLElement).closest("button")) return;
    setOpen(true);
  };

  const goHome = () => {
    setOpen(false);
    setChatMenu(null);
    onNewChat();
  };

  const selectSession = (session: SessionSummary) => {
    setOpen(false);
    setChatMenu(null);
    navigate(`/chat/session=${session.id}`);
  };

  const openSettings = () => {
    setOpen(false);
    setChatMenu(null);
    onOpenSettings();
  };

  const openArchive = () => {
    setOpen(false);
    setChatMenu(null);
    navigate("/archive");
  };

  const openMemory = () => {
    setOpen(false);
    setChatMenu(null);
    navigate("/memory");
  };

  const openKnowledge = () => {
    setOpen(false);
    setChatMenu(null);
    navigate("/knowledge");
  };

  const openSkills = () => {
    setOpen(false);
    setChatMenu(null);
    navigate("/skills");
  };

  const openSubAgents = () => {
    setOpen(false);
    setChatMenu(null);
    navigate("/sub-agents");
  };

  const openCustomAgents = () => {
    setOpen(false);
    setChatMenu(null);
    navigate("/custom-agents");
  };

  const openMultiAgent = () => {
    setOpen(false);
    setChatMenu(null);
    navigate("/multi-agent");
  };

  const openAutomations = () => {
    setOpen(false);
    setChatMenu(null);
    navigate("/automations");
  };

  const openArtifacts = () => {
    setOpen(false);
    setChatMenu(null);
    navigate("/artifacts");
  };

  const openSlides = () => {
    setOpen(false);
    setChatMenu(null);
    navigate("/slides");
  };

  const openDesigns = () => {
    setOpen(false);
    setChatMenu(null);
    navigate("/designs");
  };

  const openChannels = () => {
    setOpen(false);
    setChatMenu(null);
    navigate("/channels");
  };

  const openConnectors = () => {
    setOpen(false);
    setChatMenu(null);
    navigate("/connectors");
  };

  const openMcp = () => {
    setOpen(false);
    setChatMenu(null);
    navigate("/mcp");
  };

  const renderSession = (session: SessionSummary) => {
    const isPinned = pinnedIds.includes(session.id);
    return (
      <div
        key={session.id}
        className={`session-item${activeId === session.id ? " active" : ""}`}
        onClick={() => selectSession(session)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            selectSession(session);
          }
        }}
        role="button"
        tabIndex={0}
        title={session.title}
      >
        {session.channelId ? (
          <MessagesSquare size={17} className="session-icon" />
        ) : session.scheduleId ? (
          <CalendarClock size={17} className="session-icon" />
        ) : (
          <MessageSquare size={17} className="session-icon" />
        )}
        <span className="session-title">{session.title || "New chat"}</span>
        {isPinned && <Pin size={14} className="pin-mark" />}
        <span className="session-time">{timeAgo(session.updatedAt)}</span>
        <button
          className="session-more"
          title="Chat options"
          aria-label="Chat options"
          aria-expanded={chatMenu?.session.id === session.id}
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            const app = document.querySelector(".app");
            const scale = app ? Number(getComputedStyle(app).zoom) || 1 : 1;
            const railRect = e.currentTarget.closest(".rail")?.getBoundingClientRect();
            const menuWidth = 380;
            const menuHeight = 490;
            const availableWidth = window.innerWidth / scale;
            const availableHeight = window.innerHeight / scale;
            const preferredLeft = ((railRect?.right ?? rect.right) + 8) / scale;
            const left =
              preferredLeft + menuWidth <= availableWidth - 12 / scale
                ? preferredLeft
                : Math.max(12 / scale, (availableWidth - menuWidth) / 2);
            const top = Math.max(
              12 / scale,
              Math.min(rect.top / scale - 8, availableHeight - menuHeight - 12 / scale),
            );
            setChatMenu({ session, top, left });
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Ellipsis size={17} />
        </button>
      </div>
    );
  };

  return (
    <aside
      className={`rail${open ? " open" : ""}${resizing ? " resizing" : ""}`}
      onClick={onRailClick}
      style={open && railCustom ? { width: railWidth } : undefined}
    >
      {open && <div className="resize-handle right" {...resizeHandleProps} />}
      <div className="rail-collapsed">
        <div className="rail-brand" title="Mistgram">
          <Logo size={28} />
        </div>

        <button
          className={`rail-btn${location.pathname === "/" ? " active" : ""}`}
          data-label="New chat"
          aria-label="New chat"
          onClick={goHome}
        >
          <House size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/memory" ? " active" : ""}`}
          data-label="Memory"
          aria-label="Memory"
          onClick={openMemory}
        >
          <Brain size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/knowledge" ? " active" : ""}`}
          data-label="Knowledge"
          aria-label="Knowledge"
          onClick={openKnowledge}
        >
          <BookOpen size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/skills" ? " active" : ""}`}
          data-label="Skills"
          aria-label="Skills"
          onClick={openSkills}
        >
          <Sparkles size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/sub-agents" ? " active" : ""}`}
          data-label="Sub-agents"
          aria-label="Sub-agents"
          onClick={openSubAgents}
        >
          <Bot size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/custom-agents" ? " active" : ""}`}
          data-label="Custom agents"
          aria-label="Custom agents"
          onClick={openCustomAgents}
        >
          <UserRound size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/multi-agent" ? " active" : ""}`}
          data-label="Multi-agent"
          aria-label="Multi-agent"
          onClick={openMultiAgent}
        >
          <Users size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/automations" ? " active" : ""}`}
          data-label="Automations"
          aria-label="Automations"
          onClick={openAutomations}
        >
          <CalendarClock size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/artifacts" ? " active" : ""}`}
          data-label="Artifacts"
          aria-label="Artifacts"
          onClick={openArtifacts}
        >
          <Boxes size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/slides" ? " active" : ""}`}
          data-label="Slides"
          aria-label="Slides"
          onClick={openSlides}
        >
          <Presentation size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/designs" ? " active" : ""}`}
          data-label="Design"
          aria-label="Design"
          onClick={openDesigns}
        >
          <Palette size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/channels" ? " active" : ""}`}
          data-label="Channels"
          aria-label="Channels"
          onClick={openChannels}
        >
          <MessagesSquare size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/connectors" ? " active" : ""}`}
          data-label="Connectors"
          aria-label="Connectors"
          onClick={openConnectors}
        >
          <Plug size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/mcp" ? " active" : ""}`}
          data-label="MCP"
          aria-label="MCP servers"
          onClick={openMcp}
        >
          <McpIcon size={22} />
        </button>

        <div className="rail-spacer" />

        <button className="rail-btn" data-label="Open sidebar" aria-label="Open sidebar" onClick={() => setOpen(true)}>
          <PanelLeft size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/archive" ? " active" : ""}`}
          data-label="Archive"
          aria-label="Archive"
          onClick={openArchive}
        >
          <Archive size={19} />
        </button>
        <button
          className={`rail-btn${location.pathname === "/settings" ? " active" : ""}`}
          data-label="Settings"
          aria-label="Settings"
          onClick={openSettings}
        >
          <Settings size={19} />
        </button>
      </div>

      <div className="rail-expanded">
        <div className="sidebar-head">
          <div className="sidebar-brand">
            <span className="brand-mark"><Logo size={24} /></span>
            <span>mistgram</span>
          </div>
          <button className="icon-btn" onClick={() => setOpen(false)} title="Close sidebar">
            <X size={16} />
          </button>
        </div>

        <button className="new-chat" onClick={goHome}>
          <span className="new-chat-label">
            <Plus size={16} /> New chat
          </span>
          <span className="kbd">⌘K</span>
        </button>

        <button className={`sidebar-action${location.pathname === "/memory" ? " active" : ""}`} onClick={openMemory}>
          <Brain size={19} /> Memory
        </button>
        <button className={`sidebar-action${location.pathname === "/knowledge" ? " active" : ""}`} onClick={openKnowledge}>
          <BookOpen size={19} /> Knowledge
        </button>
        <button className={`sidebar-action${location.pathname === "/skills" ? " active" : ""}`} onClick={openSkills}>
          <Sparkles size={19} /> Skills
        </button>
        <button className={`sidebar-action${location.pathname === "/sub-agents" ? " active" : ""}`} onClick={openSubAgents}>
          <Bot size={19} /> Sub-agents
        </button>
        <button className={`sidebar-action${location.pathname === "/custom-agents" ? " active" : ""}`} onClick={openCustomAgents}>
          <UserRound size={19} /> Custom agents
        </button>
        <button className={`sidebar-action${location.pathname === "/multi-agent" ? " active" : ""}`} onClick={openMultiAgent}>
          <Users size={19} /> Multi-agent
        </button>
        <button className={`sidebar-action${location.pathname === "/automations" ? " active" : ""}`} onClick={openAutomations}>
          <CalendarClock size={19} /> Automations
        </button>
        <button className={`sidebar-action${location.pathname === "/artifacts" ? " active" : ""}`} onClick={openArtifacts}>
          <Boxes size={19} /> Artifacts
        </button>
        <button className={`sidebar-action${location.pathname === "/slides" ? " active" : ""}`} onClick={openSlides}>
          <Presentation size={19} /> Slides
        </button>
        <button className={`sidebar-action${location.pathname === "/designs" ? " active" : ""}`} onClick={openDesigns}>
          <Palette size={19} /> Design
        </button>
        <button className={`sidebar-action${location.pathname === "/channels" ? " active" : ""}`} onClick={openChannels}>
          <MessagesSquare size={19} /> Channels
        </button>
        <button className={`sidebar-action${location.pathname === "/connectors" ? " active" : ""}`} onClick={openConnectors}>
          <Plug size={19} /> Connectors
        </button>
        <button className={`sidebar-action${location.pathname === "/mcp" ? " active" : ""}`} onClick={openMcp}>
          <McpIcon size={22} /> MCP
        </button>

        <div className="sidebar-section">
          <span>Tasks</span>
          <span className="sidebar-section-shine" aria-hidden="true">
            Tasks
          </span>
        </div>
        <div className="session-list">
          {activeSessions.length === 0 && <div className="empty">No chats yet</div>}
          {groups.map((group) => (
            <div className="session-group" key={group.key}>
              <div className="session-group-label">{group.label}</div>
              {group.sessions.map(renderSession)}
            </div>
          ))}
        </div>

        <div className="sidebar-footer">
          <button className="sidebar-action" onClick={() => setOpen(false)}>
            <PanelLeft size={19} /> Collapse sidebar
          </button>
          <button className={`sidebar-action${location.pathname === "/archive" ? " active" : ""}`} onClick={openArchive}>
            <Archive size={19} /> Archive
          </button>
          <button className={`sidebar-action${location.pathname === "/settings" ? " active" : ""}`} onClick={openSettings}>
            <Settings size={19} /> Settings
          </button>
        </div>
      </div>

      {chatMenu && (
        <ChatMenu
          key={chatMenu.session.id}
          session={chatMenu.session}
          pinned={pinnedIds.includes(chatMenu.session.id)}
          providerName={
            settings?.providers.find((provider) => provider.id === chatMenu.session.providerId)?.name ?? null
          }
          top={chatMenu.top}
          left={chatMenu.left}
          onClose={() => setChatMenu(null)}
          onRename={async (title) => {
            await rename(chatMenu.session.id, title);
            setChatMenu(null);
          }}
          onTogglePin={() => togglePin(chatMenu.session)}
          onDelete={() => {
            const session = chatMenu.session;
            setChatMenu(null);
            setPendingDelete(session);
          }}
        />
      )}

      {pendingDelete && (
        <div className="confirm-overlay" onClick={() => setPendingDelete(null)}>
          <div className="confirm-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-title">Delete chat?</div>
            <div className="confirm-text">“{pendingDelete.title || "New chat"}” will be permanently deleted.</div>
            <div className="confirm-actions">
              <button className="btn" onClick={() => setPendingDelete(null)}>
                Cancel
              </button>
              <button className="btn danger" onClick={() => void confirmDelete()}>
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
