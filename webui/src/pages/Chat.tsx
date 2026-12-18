import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Files, History, Maximize2, PanelRight, UserRound, Brain, Users, Briefcase } from "lucide-react";
import { api } from "../lib/api.ts";
import { connectGlobal } from "../lib/ws.ts";
import { SessionStream } from "../lib/stream.ts";
import { chatDraftKey, clearDraft, usePersistentDraft } from "../lib/drafts.ts";
import { copyText } from "../lib/clipboard.ts";
import { NEW_ISSUE_URL } from "../lib/links.ts";
import { downloadChatJson, downloadHtml, downloadMarkdown, printConversation } from "../lib/exportChat.ts";
import { sessionAssetIds, sessionEmbeddedUrls } from "../lib/sessionAssets.ts";
import { onOpenSubAgentRequest } from "../lib/subAgentBus.ts";
import { onOpenAcpRunRequest } from "../lib/acpBus.ts";
import type {
  Attachment,
  ContextRunSummary,
  SettingsResponse,
  AcpRunSummary,
  SubAgentRunSummary,
  MemoryAgentStatus,
  TeamAgentStatus,
  TeamChatView,
} from "../lib/types.ts";
import { ChatActionsMenu } from "../components/ChatActionsMenu.tsx";
import { ChatDetailsDialog } from "../components/ChatDetailsDialog.tsx";
import { ClearConversationDialog } from "../components/ClearConversationDialog.tsx";
import { ContextDashboard } from "../components/ContextDashboard.tsx";
import { ExportChatDialog } from "../components/ExportChatDialog.tsx";
import { MessageList } from "../components/Messages.tsx";
import { PromptBox } from "../components/PromptBox.tsx";
import { QueuedPrompts } from "../components/QueuedPrompts.tsx";
import { SearchDialog } from "../components/SearchDialog.tsx";
import { ChatSidePanel, type PanelTab } from "../components/ChatSidePanel.tsx";
import { ContextRunsDialog } from "../components/ContextRunsDialog.tsx";
import { MemoryAgentDialog } from "../components/MemoryAgentDialog.tsx";
import { TeamAgentRail } from "../components/TeamAgentRail.tsx";

interface Props {
  id: string;
  embedded?: boolean;
  settings: SettingsResponse | null;
  onOpenSettings: () => void;
  refreshSessions: () => void;
  refreshSettings: () => void;
}

export function Chat({ id, embedded = false, settings, onOpenSettings, refreshSessions, refreshSettings }: Props) {
  const location = useLocation();
  const navigate = useNavigate();
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const streamRef = useRef<SessionStream | null>(null);
  const draftKey = chatDraftKey(id);
  const [text, setText] = usePersistentDraft(draftKey);
  const [error, setError] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearBusy, setClearBusy] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<PanelTab>("files");
  const [panelSlideFocus, setPanelSlideFocus] = useState<{ id: string; nonce: number } | null>(null);
  const [panelDesignFocus, setPanelDesignFocus] = useState<{ id: string; nonce: number } | null>(null);
  const [panelArtifactFocus, setPanelArtifactFocus] = useState<{ id: string; nonce: number } | null>(null);
  const [panelAttachedFocus, setPanelAttachedFocus] = useState<{ id: string; nonce: number } | null>(null);
  const [panelDirectOpen, setPanelDirectOpen] = useState(0);
  const [panelSubAgentFocus, setPanelSubAgentFocus] = useState<{ id: string; nonce: number } | null>(null);
  const [panelAcpFocus, setPanelAcpFocus] = useState<{ id: string; nonce: number } | null>(null);
  const [panelBrowserFocus, setPanelBrowserFocus] = useState<{ url: string; nonce: number } | null>(null);
  const [subAgentRuns, setSubAgentRuns] = useState<SubAgentRunSummary[]>([]);
  const [acpRuns, setAcpRuns] = useState<AcpRunSummary[]>([]);
  const [contextRuns, setContextRuns] = useState<ContextRunSummary[]>([]);
  const [contextOpen, setContextOpen] = useState(false);
  const [memoryAgent, setMemoryAgent] = useState<MemoryAgentStatus | null>(null);
  const [memoryAgentOpen, setMemoryAgentOpen] = useState(false);
  const [teamView, setTeamView] = useState<TeamChatView | null>(null);
  const [teamTitle, setTeamTitle] = useState("");
  const [teamChecked, setTeamChecked] = useState(false);
  const [activeAgent, setActiveAgent] = useState<string | null>(null);
  const [agentStatuses, setAgentStatuses] = useState<Record<string, TeamAgentStatus>>({});

  const isTeamChat = Boolean(teamView);
  const activeAgentChatId = activeAgent;
  const activeSessionId = isTeamChat ? activeAgentChatId ?? id : id;
  const activeAgentSummary = teamView?.agents.find((agent) => agent.chatAgentId === activeAgentChatId) ?? null;

  const refreshTeam = useCallback(() => {
    if (!id) return;
    api
      .teamChat(id)
      .then((view) => {
        setTeamView(view);
        setTeamTitle(view.session.title);
        setAgentStatuses((previous) => ({
          ...previous,
          ...Object.fromEntries(view.agents.map((agent) => [agent.agentId, agent.status])),
        }));
      })
      .catch(() => {});
  }, [id]);

  const refreshSubAgentRuns = useCallback(() => {
    if (!activeSessionId) return;
    api
      .subAgentRuns(activeSessionId)
      .then((res) => setSubAgentRuns(res.runs))
      .catch(() => {});
  }, [activeSessionId]);

  const refreshAcpRuns = useCallback(() => {
    if (!activeSessionId) return;
    api
      .acpRuns(activeSessionId)
      .then((res) => setAcpRuns(res.runs))
      .catch(() => {});
  }, [activeSessionId]);

  const refreshContextRuns = useCallback(() => {
    if (!activeSessionId) return;
    api
      .contextRuns(activeSessionId)
      .then((res) => setContextRuns(res.runs))
      .catch(() => {});
  }, [activeSessionId]);

  const refreshMemoryAgent = useCallback(() => {
    if (!activeSessionId) return;
    api
      .memoryAgentStatus(activeSessionId)
      .then(setMemoryAgent)
      .catch(() => {});
  }, [activeSessionId]);

  useEffect(() => {
    if (!activeSessionId) return;
    refreshSubAgentRuns();
    refreshAcpRuns();
    refreshContextRuns();
    refreshMemoryAgent();
    return connectGlobal((event) => {
      if (event.type === "subagent_run" && event.sessionId === activeSessionId) refreshSubAgentRuns();
      if (event.type === "acp_run" && event.sessionId === activeSessionId) refreshAcpRuns();
      if (event.type === "context_run" && event.sessionId === activeSessionId) refreshContextRuns();
      if (event.type === "memory_run" && event.sessionId === activeSessionId) refreshMemoryAgent();
    });
  }, [activeSessionId, refreshSubAgentRuns, refreshAcpRuns, refreshContextRuns, refreshMemoryAgent]);

  // A team chat and a normal chat share this page. Ask the team endpoint first: a 404 means this
  // is an ordinary session, so the normal stream opens unchanged.
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setTeamView(null);
    setTeamChecked(false);
    setActiveAgent(null);
    setAgentStatuses({});
    api
      .teamChat(id)
      .then((view) => {
        if (cancelled) return;
        setTeamView(view);
        setTeamTitle(view.session.title);
        // A CEO chat opens on the CEO; a team chat opens on the leader.
        const first = view.ceo
          ? view.agents.find((agent) => agent.role === "ceo")
          : view.agents.find((agent) => agent.role === "leader");
        setActiveAgent((first ?? view.agents[0])?.chatAgentId ?? null);
        setAgentStatuses(Object.fromEntries(view.agents.map((agent) => [agent.agentId, agent.status])));
      })
      .catch(() => {
        if (!cancelled) setTeamView(null);
      })
      .finally(() => {
        if (!cancelled) setTeamChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  useEffect(() => {
    if (!id || !teamChecked) return;
    const teamChatId = teamView?.chat.id ?? null;
    const agentChatId = activeAgent;
    const teamMode = Boolean(teamChatId && agentChatId);
    const stream = teamMode
      ? new SessionStream({
          load: (chatAgentId: string) => api.teamAgentSnapshot(teamChatId!, chatAgentId),
          eventsBase: `/api/teams/chats/${teamChatId}/agents`,
        })
      : new SessionStream();
    streamRef.current = stream;
    const unsubscribe = stream.subscribe(bump);
    void stream.open(teamMode ? agentChatId! : id);
    refreshSessions();
    return () => {
      unsubscribe();
      stream.dispose();
      streamRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, teamChecked, teamView?.chat.id, activeAgent]);

  // Live agent statuses and the chat title arrive on the global socket.
  useEffect(() => {
    if (!id) return;
    return connectGlobal((event) => {
      if (event.sessionId !== id) return;
      if (event.type === "title" && event.title) setTeamTitle(event.title);
      if (event.type === "team_chat" && event.agentId && event.status) {
        setAgentStatuses((previous) => ({
          ...previous,
          [event.agentId!]: event.status as TeamAgentStatus,
        }));
        if (event.status !== "running") refreshTeam();
      }
    });
  }, [id, refreshTeam]);

  const stream = streamRef.current;
  const title = isTeamChat ? teamTitle || stream?.title || "New chat" : stream?.title || "New chat";
  const focusMessageId = (location.state as { focusMessageId?: string } | null)?.focusMessageId ?? null;
  const focusAttachedId = (location.state as { focusAttached?: string } | null)?.focusAttached ?? null;

  useEffect(() => {
    if (embedded || !focusAttachedId) return;
    setPanelAttachedFocus((previous) => ({ id: focusAttachedId, nonce: (previous?.nonce ?? 0) + 1 }));
    setPanelTab("attached");
    setPanelOpen(true);
    navigate(location.pathname, { replace: true, state: null });
  }, [embedded, focusAttachedId, location.pathname, navigate]);

  const drafted = useRef(false);
  useEffect(() => {
    if (embedded) return;
    // StrictMode double-invokes effects, so the handoff must be one-shot.
    if (drafted.current) return;
    const draft = (location.state as { draft?: string; attachments?: Attachment[] } | null) ?? null;
    if (!draft?.draft && !draft?.attachments?.length) return;
    drafted.current = true;
    navigate(location.pathname, { replace: true, state: null });
    void (async () => {
      try {
        await api.sendMessage(id, draft.draft ?? "", draft.attachments ?? []);
        setText("");
        clearDraft(draftKey);
        refreshSessions();
      } catch (err) {
        setError((err as Error).message);
        setText(draft.draft ?? "");
        onOpenSettings();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!focusMessageId) return;
    const timer = window.setTimeout(() => {
      navigate(location.pathname, { replace: true, state: null });
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [focusMessageId, location.pathname, navigate]);

  const busy = stream?.status === "running";
  const messages = stream?.messages ?? [];
  const sessionAssets = useMemo(() => sessionAssetIds(messages), [messages]);
  const chatUrls = useMemo(() => sessionEmbeddedUrls(messages), [messages]);
  const streamingId = busy ? [...messages].reverse().find((m) => m.role === "assistant" && !m.done)?.id ?? null : null;
  const toolCallCount = messages.reduce((count, message) => count + (message.toolCalls?.length ?? 0), 0);
  const archived = Boolean(stream?.archived);

  const providerId = stream?.providerId ?? settings?.settings.default_provider ?? null;
  const modelId = stream?.modelId ?? settings?.settings.default_model ?? null;
  const provider = settings?.providers.find((p) => p.id === providerId) ?? null;
  const providerName = provider?.name ?? null;
  const contextMethod = settings?.context?.method ?? "compaction";
  const contextThreshold =
    contextMethod === "compaction"
      ? (settings?.context?.compactThreshold ?? 90)
      : contextMethod === "sliding"
        ? (settings?.context?.slidingThreshold ?? 99)
        : null;

  const send = async (value: string, attachments: Attachment[]) => {
    if (!id) return;
    setError(null);
    try {
      if (isTeamChat) {
        if (!activeAgentChatId) {
          setError("Choose a team agent first.");
          return;
        }
        const res = await api.teamSendMessage(id, activeAgentChatId, value, attachments);
        if (res.delivered === "notified") {
          setError("That agent is working — your message will be appended with its next tool results.");
        }
        refreshTeam();
      } else {
        await api.sendMessage(id, value, attachments);
      }
      setText("");
      clearDraft(draftKey);
      refreshSessions();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  /** A generated page's form or button: send without touching the composer draft. */
  const sendFromGeneratedUi = (value: string) => {
    if (!id) return;
    setError(null);
    const request = isTeamChat && activeAgentChatId
      ? api.teamSendMessage(id, activeAgentChatId, value, [])
      : api.sendMessage(id, value, []);
    void request.then(() => refreshSessions()).catch((err) => setError((err as Error).message));
  };

  const abort = async () => {
    if (!id) return;
    if (isTeamChat && activeAgentChatId) {
      await api.teamAbort(id, activeAgentChatId);
      refreshTeam();
      return;
    }
    await api.abort(id);
  };

  const removeQueued = async (queueId: string) => {
    if (!id) return;
    setError(null);
    try {
      await api.removeQueued(id, queueId);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const retry = async () => {
    if (!id || isTeamChat) return;
    setError(null);
    try {
      await api.retry(id);
      refreshSessions();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const openSlides = (projectId: string) => {
    if (embedded) {
      navigate("/slides");
      return;
    }
    setPanelSlideFocus((previous) => ({ id: projectId, nonce: (previous?.nonce ?? 0) + 1 }));
    setPanelTab("slides");
    setPanelOpen(true);
  };

  const openDesign = (designId: string) => {
    if (embedded) {
      navigate("/designs");
      return;
    }
    setPanelDesignFocus((previous) => ({ id: designId, nonce: (previous?.nonce ?? 0) + 1 }));
    setPanelTab("design");
    setPanelOpen(true);
  };

  const openArtifact = (artifactId: string) => {
    if (embedded) {
      navigate("/artifacts");
      return;
    }
    setPanelArtifactFocus((previous) => ({ id: artifactId, nonce: (previous?.nonce ?? 0) + 1 }));
    setPanelTab("artifacts");
    setPanelOpen(true);
  };

  const openUrl = (url: string) => {
    if (embedded) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    setPanelBrowserFocus((previous) => ({ url, nonce: (previous?.nonce ?? 0) + 1 }));
    setPanelTab("browser");
    setPanelOpen(true);
  };

  const openAttached = (fileId: string) => {
    if (embedded) {
      navigate(`/chat/session=${id}`, { state: { focusAttached: fileId } });
      return;
    }
    setPanelAttachedFocus((previous) => ({ id: fileId, nonce: (previous?.nonce ?? 0) + 1 }));
    setPanelTab("attached");
    setPanelOpen(true);
  };

  const openAttachedPanel = () => {
    setPanelAttachedFocus(null);
    setPanelTab("attached");
    setPanelDirectOpen((value) => value + 1);
    setPanelOpen(true);
  };

  const openSubAgent = useCallback(
    (runId: string) => {
      if (embedded) {
        navigate(`/chat/session=${id}`);
        return;
      }
      refreshSubAgentRuns();
      setPanelSubAgentFocus((previous) => ({ id: runId, nonce: (previous?.nonce ?? 0) + 1 }));
      setPanelTab("subagents");
      setPanelOpen(true);
    },
    [embedded, id, navigate, refreshSubAgentRuns],
  );

  useEffect(() => onOpenSubAgentRequest(openSubAgent), [openSubAgent]);

  const openAcpRun = useCallback(
    (runId: string) => {
      if (embedded) {
        navigate(`/chat/session=${id}`);
        return;
      }
      refreshAcpRuns();
      setPanelAcpFocus((previous) => ({ id: runId, nonce: (previous?.nonce ?? 0) + 1 }));
      setPanelTab("acp");
      setPanelOpen(true);
    },
    [embedded, id, navigate, refreshAcpRuns],
  );

  useEffect(() => onOpenAcpRunRequest(openAcpRun), [openAcpRun]);

  const changeWorkspace = async (path: string) => {
    if (!id) return;
    if (isTeamChat) {
      const view = await api.updateTeamChatSettings(id, { workspace: path });
      setTeamView(view);
      await api.setDefaultWorkspace(path).catch(() => null);
      refreshSettings();
      await streamRef.current?.open(activeSessionId);
      bump();
      return;
    }
    const res = await api.setWorkspace(id, path);
    await api.setDefaultWorkspace(path).catch(() => null);
    streamRef.current?.applySession(res.session);
    refreshSettings();
    bump();
  };

  const changeModel = async (providerId: string, modelId: string) => {
    if (!id) return;
    setError(null);
    try {
      await api.saveSettings({ default_provider: providerId, default_model: modelId });
      if (isTeamChat) {
        const models = await api.models(providerId).catch(() => null);
        const contextWindow = models?.models.find((model) => model.id === modelId)?.contextWindow ?? null;
        const view = await api.updateTeamChatSettings(id, { providerId, modelId, contextWindow });
        setTeamView(view);
        refreshSettings();
        await streamRef.current?.open(activeSessionId);
        bump();
        return;
      }
      const res = await api.setSessionModel(id, providerId, modelId);
      streamRef.current?.applySession(res.session);
      refreshSettings();
      bump();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  // ---- header menu actions --------------------------------------------
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const pinned = Boolean(settings?.settings.pinned_sessions?.includes(id));

  useEffect(() => {
    if (!renameOpen && !deleteOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (renameOpen && !renameBusy) setRenameOpen(false);
      if (deleteOpen && !deleteBusy) setDeleteOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [renameOpen, renameBusy, deleteOpen, deleteBusy]);

  const openRename = () => {
    setRenameValue(title);
    setRenameError(null);
    setRenameOpen(true);
  };

  const saveRename = async () => {
    if (!id) return;
    const next = renameValue.trim();
    if (!next) {
      setRenameError("Title cannot be empty.");
      return;
    }
    setRenameBusy(true);
    setRenameError(null);
    try {
      await api.rename(id, next);
      refreshSessions();
      setRenameOpen(false);
    } catch (err) {
      setRenameError((err as Error).message);
    } finally {
      setRenameBusy(false);
    }
  };

  const togglePin = async () => {
    if (!id) return;
    const current = settings?.settings.pinned_sessions ?? [];
    const next = pinned ? current.filter((sessionId) => sessionId !== id) : [...current, id];
    await api.saveSettings({ pinned_sessions: next });
    refreshSettings();
  };

  const fork = async () => {
    if (!id) return;
    const res = await api.fork(id);
    refreshSessions();
    navigate(`/chat/session=${res.session.id}`);
  };

  const copyLink = async (): Promise<boolean> => {
    if (!id) return false;
    return copyText(`${window.location.origin}/chat/session=${id}`);
  };

  const newChat = () => navigate("/");

  const archive = async () => {
    if (!id) return;
    const next = !archived;
    const res = await api.setArchived(id, next);
    streamRef.current?.applySession(res.session);
    refreshSessions();
    if (next) navigate("/", { replace: true });
  };

  const download = async () => {
    if (!id) return;
    downloadChatJson(await api.exportSession(id));
  };

  const openSearchResult = (sessionId: string, messageId: string | null) => {
    setSearchOpen(false);
    navigate(`/chat/session=${sessionId}`, { state: messageId ? { focusMessageId: messageId } : null });
  };

  const clearConversation = async (all: boolean, turnIds: string[]) => {
    if (!id) return;
    setClearBusy(true);
    setClearError(null);
    try {
      if (isTeamChat && activeAgentChatId) {
        await api.teamClear(id, activeAgentChatId);
        setClearOpen(false);
        await streamRef.current?.open(activeAgentChatId);
        return;
      }
      await api.clear(id, { all, turnIds });
      setClearOpen(false);
      refreshSessions();
      await streamRef.current?.open(id);
    } catch (err) {
      setClearError((err as Error).message);
    } finally {
      setClearBusy(false);
    }
  };

  const reportProblem = () => {
    const url = new URL(NEW_ISSUE_URL);
    url.searchParams.set("title", `Problem with chat: ${title}`);
    url.searchParams.set(
      "body",
      `Describe the problem here.\n\n---\nSession: ${id}\nPage: ${window.location.href}\nApp: Mistgram`,
    );
    window.open(url.toString(), "_blank", "noopener,noreferrer");
  };

  const confirmDelete = async () => {
    if (!id) return;
    setDeleteBusy(true);
    try {
      await api.remove(id);
      clearDraft(draftKey);
      refreshSessions();
      setDeleteOpen(false);
      navigate("/", { replace: true });
    } catch (err) {
      setDeleteError((err as Error).message);
      setDeleteBusy(false);
    }
  };

  // ---- render ---------------------------------------------------------
  return (
    <div className="main">
      <div className="chat-shell">
        {isTeamChat && teamView && (
          <TeamAgentRail
            view={teamView}
            activeAgentId={activeAgentChatId}
            statuses={agentStatuses}
            onSelect={(chatAgentId) => setActiveAgent(chatAgentId)}
          />
        )}
        <div className="chat-column">
          <div className={`topbar${embedded ? " embedded" : ""}`}>
        <div className="topbar-title" title={title}>
          {title || "New chat"}
        </div>
        {isTeamChat && teamView?.ceo && (
          <span className="agent-badge team-badge ceo-badge" title={`CEO agent: ${teamView.ceo.name}`}>
            <Briefcase size={12} />
            {teamView.ceo.name}
            {activeAgentSummary && activeAgentSummary.role !== "ceo" && (
              <span className="team-badge-agent">· {activeAgentSummary.name}</span>
            )}
          </span>
        )}
        {isTeamChat && teamView && !teamView.ceo && teamView.team && (
          <span className="agent-badge team-badge" title={`Multi-agent team: ${teamView.team.name}`}>
            <Users size={12} />
            {teamView.team.name}
            {activeAgentSummary && <span className="team-badge-agent">· {activeAgentSummary.name}</span>}
          </span>
        )}
        {!isTeamChat && stream?.customAgent && (
          <span className="agent-badge" title={`Custom agent: ${stream.customAgent}`}>
            <UserRound size={12} />
            {stream.customAgent}
          </span>
        )}
        <span className={`dot ${stream?.status ?? "idle"}`} />
        <div className="topbar-spacer" />
        {!embedded && (
          <button
            className={`icon-btn${panelOpen ? " active" : ""}`}
            onClick={() => setPanelOpen((value) => !value)}
            title={panelOpen ? "Hide side panel" : "Show side panel"}
            aria-label="Toggle side panel"
            aria-expanded={panelOpen}
          >
            <PanelRight size={16} />
          </button>
        )}
        {embedded ? (
          <button
            className="icon-btn"
            onClick={() => navigate(`/chat/session=${id}`)}
            title="Open full chat"
            aria-label="Open full chat"
          >
            <Maximize2 size={16} />
          </button>
        ) : (
          <>
            <button
              className={`icon-btn files-btn${panelOpen && panelTab === "attached" ? " active" : ""}`}
              onClick={openAttachedPanel}
              title="Attached files"
              aria-label="Attached files"
            >
              <Files size={16} />
              {(stream?.attachedFiles?.length ?? 0) > 0 && (
                <span className="files-count" aria-hidden="true">
                  {stream?.attachedFiles?.length}
                </span>
              )}
            </button>
            <button
              className={`icon-btn context-runs-btn${contextOpen ? " active" : ""}`}
              onClick={() => {
                refreshContextRuns();
                setContextOpen(true);
              }}
              title="Context management runs"
              aria-label="Context management runs"
            >
              <History size={16} />
              {contextRuns.some((run) => run.status === "running") ? (
                <span className="context-runs-live" aria-hidden="true" />
              ) : contextRuns.length > 0 ? (
                <span className="context-runs-count" aria-hidden="true">
                  {contextRuns.length}
                </span>
              ) : null}
            </button>
            {!embedded && !isTeamChat && (
              <button
                className={`icon-btn memory-agent-btn${memoryAgentOpen ? " active" : ""}`}
                onClick={() => {
                  refreshMemoryAgent();
                  setMemoryAgentOpen(true);
                }}
                title="Memory agent"
                aria-label="Memory agent"
              >
                <Brain size={16} />
                {memoryAgent?.running ? (
                  <span className="memory-agent-live" aria-hidden="true" />
                ) : (memoryAgent?.runs.length ?? 0) > 0 ? (
                  <span className="context-runs-count" aria-hidden="true">
                    {memoryAgent?.runs.length}
                  </span>
                ) : null}
              </button>
            )}
            <ContextDashboard
              key={id}
              used={stream?.usage.prompt ?? 0}
              contextTokens={stream?.contextTokens ?? 0}
              completion={stream?.usage.completion ?? 0}
              total={stream?.usage.total ?? 0}
              contextWindow={stream?.contextWindow ?? null}
              modelId={modelId}
              providerName={providerName}
              workspace={stream?.workspace ?? settings?.settings.default_workspace ?? ""}
              messageCount={messages.length}
              toolCallCount={toolCallCount}
              contextMethod={contextMethod}
              contextThreshold={contextThreshold}
              contextBusy={stream?.contextBusy ?? false}
              contextAction={stream?.contextAction ?? null}
              contextLast={stream?.contextLast ?? null}
            />
            <ChatActionsMenu
              pinned={pinned}
              archived={archived}
              onRename={openRename}
              onTogglePin={togglePin}
              onArchive={archive}
              onFork={fork}
              onNewChat={newChat}
              onViewDetails={() => setDetailsOpen(true)}
              onExport={() => setExportOpen(true)}
              onDownload={download}
              onSideBySide={() => navigate(`/side-by-side?left=${id}`)}
              onSearch={() => setSearchOpen(true)}
              onPrint={() => {
                if (stream) printConversation(stream, messages, providerName);
              }}
              onReport={reportProblem}
              onClear={() => {
                setClearError(null);
                setClearOpen(true);
              }}
              onCopyLink={copyLink}
              teamMode={isTeamChat}
              onDelete={() => {
                setDeleteError(null);
                setDeleteOpen(true);
              }}
            />
          </>
        )}
      </div>

      <MessageList
        messages={messages}
        streamingId={streamingId}
        busy={Boolean(busy)}
        loading={stream?.loading ?? true}
        sessionId={activeSessionId}
        focusMessageId={focusMessageId}
        onRetry={isTeamChat ? undefined : () => void retry()}
        onOpenSlides={openSlides}
        onOpenDesigns={openDesign}
        onOpenArtifacts={openArtifact}
        onOpenAttached={openAttached}
        onOpenSubAgent={openSubAgent}
        onOpenAcpAgent={openAcpRun}
        onOpenUrl={openUrl}
        onSendMessage={sendFromGeneratedUi}
      />

      {stream?.error && <div className="error-box" style={{ margin: "0 24px 12px" }}>{stream.error}</div>}

      <div className="composer">
        <div className="composer-inner">
          <QueuedPrompts
            items={stream?.queuedMessages ?? []}
            onRemove={(queueId) => void removeQueued(queueId)}
          />
          <PromptBox
            value={text}
            onChange={setText}
            onSubmit={send}
            busy={busy}
            onAbort={abort}
            workspace={stream?.workspace ?? settings?.settings.default_workspace ?? ""}
            onWorkspaceChange={changeWorkspace}
            providerId={providerId}
            providerName={providerName}
            provider={provider}
            modelId={modelId}
            onModelSelect={(nextProviderId, nextModelId) => void changeModel(nextProviderId, nextModelId)}
            onOpenSettings={onOpenSettings}
            uploadSession={activeSessionId}
            placeholder={
              isTeamChat
                ? `Message ${activeAgentSummary?.name ?? "a team agent"}…`
                : "Reply, steer, or give the agent a new task…"
            }
          />
          {error && <div className="hint" style={{ paddingTop: 6 }}>{error}</div>}
        </div>
      </div>
        </div>
        {!embedded && (
          <ChatSidePanel
            open={panelOpen}
            tab={panelTab}
            onTab={(next) => {
              setPanelTab(next);
              setPanelOpen(true);
            }}
            onToggle={() => setPanelOpen((value) => !value)}
            sessionId={activeSessionId}
            workspace={stream?.workspace ?? settings?.settings.default_workspace ?? ""}
            slideFocus={panelSlideFocus}
            designFocus={panelDesignFocus}
            artifactFocus={panelArtifactFocus}
            attachedFocus={panelAttachedFocus}
            attachedFiles={stream?.attachedFiles ?? []}
            directOpen={panelDirectOpen}
            subAgentFocus={panelSubAgentFocus}
            subAgentRuns={subAgentRuns}
            acpFocus={panelAcpFocus}
            acpRuns={acpRuns}
            sessionAssets={sessionAssets}
            browserFocus={panelBrowserFocus}
            onBrowserFocusHandled={() => setPanelBrowserFocus(null)}
            chatUrls={chatUrls}
          />
        )}
      </div>

      {!embedded && detailsOpen && stream && (
        <ChatDetailsDialog
          open
          session={stream}
          messages={messages}
          providerName={providerName}
          onClose={() => setDetailsOpen(false)}
        />
      )}

      {!embedded && exportOpen && stream && (
        <ExportChatDialog
          open
          onClose={() => setExportOpen(false)}
          onMarkdown={() => downloadMarkdown(stream, messages, providerName)}
          onHtml={() => downloadHtml(stream, messages, providerName)}
        />
      )}

      {!embedded && (
        <ClearConversationDialog
          open={clearOpen}
          single={isTeamChat}
          messages={isTeamChat ? [] : messages}
          busy={clearBusy}
          error={clearError}
          onClose={() => setClearOpen(false)}
          onClear={(all, turnIds) => void clearConversation(all, turnIds)}
        />
      )}

      {!embedded && (
        <SearchDialog
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          onOpenResult={openSearchResult}
          sessionId={id}
          sessionTitle={title}
        />
      )}

      {!embedded && (
        <ContextRunsDialog
          open={contextOpen}
          runs={contextRuns}
          onClose={() => setContextOpen(false)}
          onRefresh={refreshContextRuns}
        />
      )}

      {!embedded && (
        <MemoryAgentDialog
          open={memoryAgentOpen}
          sessionId={id}
          onClose={() => setMemoryAgentOpen(false)}
          onStatus={setMemoryAgent}
        />
      )}

      {renameOpen && (
        <div className="confirm-overlay" onClick={() => !renameBusy && setRenameOpen(false)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Rename chat</div>
            <div className="field" style={{ margin: "12px 0 16px" }}>
              <label>Chat name</label>
              <input
                autoFocus
                value={renameValue}
                onChange={(event) => setRenameValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void saveRename();
                  if (event.key === "Escape") setRenameOpen(false);
                }}
                disabled={renameBusy}
              />
            </div>
            {renameError && <div className="error-box">{renameError}</div>}
            <div className="confirm-actions">
              <button className="btn" onClick={() => setRenameOpen(false)} disabled={renameBusy}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void saveRename()} disabled={renameBusy}>
                {renameBusy ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteOpen && (
        <div className="confirm-overlay" onClick={() => !deleteBusy && setDeleteOpen(false)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Delete chat?</div>
            <div className="confirm-text">“{title || "New chat"}” will be permanently deleted.</div>
            {deleteError && <div className="error-box">{deleteError}</div>}
            <div className="confirm-actions">
              <button className="btn" onClick={() => setDeleteOpen(false)} disabled={deleteBusy}>
                Cancel
              </button>
              <button className="btn danger" onClick={() => void confirmDelete()} disabled={deleteBusy}>
                {deleteBusy ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
