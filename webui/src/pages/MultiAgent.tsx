import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Briefcase,
  Check,
  Crown,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  Power,
  PowerOff,
  Search,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import { api } from "../lib/api.ts";
import type { Ceo, CeoDraft, Team, TeamAgentDraft, TeamAgentRole, TeamsResponse } from "../lib/types.ts";

interface DraftAgent {
  key: string;
  id?: string;
  role: TeamAgentRole;
  name: string;
  description: string;
  systemPrompt: string;
  logo: string | null;
}

interface Draft {
  id?: string;
  name: string;
  description: string;
  logo: string | null;
  agents: DraftAgent[];
}

const MAX_LOGO_BYTES = 4 * 1024 * 1024;

let draftKey = 0;
function nextKey(): string {
  draftKey += 1;
  return `draft_${draftKey}`;
}

function emptyMember(): DraftAgent {
  return { key: nextKey(), role: "member", name: "", description: "", systemPrompt: "", logo: null };
}

function draftFromTeam(team: Team): Draft {
  return {
    id: team.id,
    name: team.name,
    description: team.description,
    logo: team.logo,
    agents: team.agents.map((agent) => ({
      key: nextKey(),
      id: agent.id,
      role: agent.role,
      name: agent.name,
      description: agent.description,
      systemPrompt: agent.systemPrompt,
      logo: agent.logo,
    })),
  };
}

function emptyDraft(): Draft {
  return {
    name: "",
    description: "",
    logo: null,
    agents: [
      { key: nextKey(), role: "leader", name: "", description: "", systemPrompt: "", logo: null },
      emptyMember(),
    ],
  };
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not read that image."));
    reader.readAsDataURL(file);
  });
}

function LogoPicker({
  logo,
  name,
  size = 44,
  onChange,
  disabled,
}: {
  logo: string | null;
  name: string;
  size?: number;
  onChange: (logo: string | null) => void;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (!file.type.startsWith("image/")) {
      setError("Use an image file.");
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setError("The logo must be 4 MB or smaller.");
      return;
    }
    setBusy(true);
    try {
      const dataUrl = await readAsDataUrl(file);
      const res = await api.uploadTeamAsset(dataUrl);
      onChange(res.url);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="team-logo-picker">
      {logo ? (
        <img className="team-logo-preview" src={logo} width={size} height={size} alt="" />
      ) : (
        <span className="team-logo-preview fallback" style={{ width: size, height: size, fontSize: size * 0.32 }}>
          {initials(name) || <Users size={size * 0.4} />}
        </span>
      )}
      <div className="team-logo-actions">
        <label className={`btn team-logo-btn${busy || disabled ? " disabled" : ""}`}>
          {busy ? <Loader2 size={13} className="spin" /> : <Upload size={13} />}
          {logo ? "Replace" : "Upload logo"}
          <input
            type="file"
            accept="image/*"
            hidden
            disabled={busy || disabled}
            onChange={(event) => {
              void pick(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
        </label>
        {logo && (
          <button type="button" className="btn team-logo-remove" onClick={() => onChange(null)} disabled={busy}>
            <X size={12} /> Remove
          </button>
        )}
      </div>
      {error && <div className="team-logo-error">{error}</div>}
    </div>
  );
}

export function MultiAgentPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<TeamsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [menuId, setMenuId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Team | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [ceos, setCeos] = useState<Ceo[]>([]);
  const [ceoDraft, setCeoDraft] = useState<CeoDraft | null>(null);
  const [ceoBusy, setCeoBusy] = useState(false);
  const [ceoError, setCeoError] = useState<string | null>(null);
  const [ceoMenuId, setCeoMenuId] = useState<string | null>(null);
  const [ceoChatBusy, setCeoChatBusy] = useState<string | null>(null);
  const [ceoDeleteTarget, setCeoDeleteTarget] = useState<Ceo | null>(null);
  const [ceoDeleteBusy, setCeoDeleteBusy] = useState(false);
  const [ceoDeleteError, setCeoDeleteError] = useState<string | null>(null);
  const noticeTimer = useRef<number | null>(null);

  const flash = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 6000);
  }, []);

  const load = useCallback(async () => {
    try {
      const [teams, ceoList] = await Promise.all([api.teams(), api.ceos()]);
      setData(teams);
      setCeos(ceoList.ceos);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    };
  }, [load]);

  useEffect(() => {
    if (!menuId && !ceoMenuId) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest(".team-card-menu-wrap") || target?.closest(".ceo-card-menu-wrap")) return;
      setMenuId(null);
      setCeoMenuId(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuId(null);
        setCeoMenuId(null);
      }
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuId, ceoMenuId]);

  useEffect(() => {
    if (!draft && !deleteTarget && !ceoDraft && !ceoDeleteTarget) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (draft && !draftBusy) setDraft(null);
      if (deleteTarget && !deleteBusy) setDeleteTarget(null);
      if (ceoDraft && !ceoBusy) setCeoDraft(null);
      if (ceoDeleteTarget && !ceoDeleteBusy) setCeoDeleteTarget(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [draft, draftBusy, deleteTarget, deleteBusy, ceoDraft, ceoBusy, ceoDeleteTarget, ceoDeleteBusy]);

  const teams = data?.teams ?? [];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return teams;
    return teams.filter(
      (team) =>
        team.name.toLowerCase().includes(q) ||
        team.description.toLowerCase().includes(q) ||
        team.agents.some(
          (agent) => agent.name.toLowerCase().includes(q) || agent.description.toLowerCase().includes(q),
        ),
    );
  }, [teams, query]);
  const activeCount = teams.filter((team) => team.enabled).length;

  const openChat = async (team: Team) => {
    setMenuId(null);
    setError(null);
    if (!team.enabled) {
      setError(`Activate “${team.name}” before starting a chat.`);
      return;
    }
    setBusyId(team.id);
    try {
      const view = await api.createTeamChat(team.id);
      navigate(`/chat/session=${view.session.id}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const toggleActive = async (team: Team) => {
    setMenuId(null);
    setBusyId(team.id);
    setError(null);
    try {
      const res = team.enabled ? await api.deactivateTeam(team.id) : await api.activateTeam(team.id);
      setData((prev) =>
        prev ? { ...prev, teams: prev.teams.map((entry) => (entry.id === res.team.id ? res.team : entry)) } : prev,
      );
      flash(res.team.enabled ? `“${res.team.name}” is active.` : `“${res.team.name}” is paused.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const saveDraft = async () => {
    if (!draft) return;
    setDraftBusy(true);
    setDraftError(null);
    const agents: TeamAgentDraft[] = draft.agents.map((agent) => ({
      ...(agent.id ? { id: agent.id } : {}),
      role: agent.role,
      name: agent.name.trim(),
      description: agent.description.trim(),
      systemPrompt: agent.systemPrompt,
      logo: agent.logo,
    }));
    try {
      const body = {
        name: draft.name,
        description: draft.description,
        logo: draft.logo,
        agents,
      };
      if (draft.id) await api.updateTeam(draft.id, body);
      else await api.createTeam({ ...body, enabled: true });
      setDraft(null);
      await load();
      flash(draft.id ? "Team updated." : "Team created and activated.");
    } catch (err) {
      setDraftError((err as Error).message);
    } finally {
      setDraftBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await api.deleteTeam(deleteTarget.id);
      setDeleteTarget(null);
      await load();
      flash("Team deleted.");
    } catch (err) {
      setDeleteError((err as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const emptyCeoDraft = (): CeoDraft => ({
    name: "",
    description: "",
    systemPrompt: "",
    logo: null,
    teamIds: [],
  });

  const ceoDraftFromCeo = (ceo: Ceo): CeoDraft => ({
    id: ceo.id,
    name: ceo.name,
    description: ceo.description,
    systemPrompt: ceo.systemPrompt,
    logo: ceo.logo,
    teamIds: ceo.teams.map((team) => team.id),
  });

  const updateCeoDraft = (patch: Partial<CeoDraft>) =>
    setCeoDraft((current) => (current ? { ...current, ...patch } : current));

  const toggleCeoTeam = (teamId: string) =>
    setCeoDraft((current) =>
      current
        ? {
            ...current,
            teamIds: current.teamIds.includes(teamId)
              ? current.teamIds.filter((id) => id !== teamId)
              : [...current.teamIds, teamId],
          }
        : current,
    );

  const saveCeo = async () => {
    if (!ceoDraft) return;
    setCeoBusy(true);
    setCeoError(null);
    const body = {
      name: ceoDraft.name,
      description: ceoDraft.description,
      systemPrompt: ceoDraft.systemPrompt,
      logo: ceoDraft.logo,
      teamIds: ceoDraft.teamIds,
    };
    try {
      if (ceoDraft.id) await api.updateCeo(ceoDraft.id, body);
      else await api.createCeo(body);
      setCeoDraft(null);
      await load();
      flash(ceoDraft.id ? "CEO agent updated." : "CEO agent created.");
    } catch (err) {
      setCeoError((err as Error).message);
    } finally {
      setCeoBusy(false);
    }
  };

  const openCeoChat = async (ceo: Ceo) => {
    setCeoMenuId(null);
    setError(null);
    setCeoChatBusy(ceo.id);
    try {
      const view = await api.createCeoChat(ceo.id);
      navigate(`/chat/session=${view.session.id}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCeoChatBusy(null);
    }
  };

  const confirmCeoDelete = async () => {
    if (!ceoDeleteTarget) return;
    setCeoDeleteBusy(true);
    setCeoDeleteError(null);
    try {
      await api.deleteCeo(ceoDeleteTarget.id);
      setCeoDeleteTarget(null);
      await load();
      flash("CEO agent deleted.");
    } catch (err) {
      setCeoDeleteError((err as Error).message);
    } finally {
      setCeoDeleteBusy(false);
    }
  };

  const updateDraft = (patch: Partial<Draft>) => setDraft((current) => (current ? { ...current, ...patch } : current));
  const updateAgent = (key: string, patch: Partial<DraftAgent>) =>
    setDraft((current) =>
      current
        ? { ...current, agents: current.agents.map((agent) => (agent.key === key ? { ...agent, ...patch } : agent)) }
        : current,
    );

  const leader = draft?.agents.find((agent) => agent.role === "leader") ?? null;
  const members = draft?.agents.filter((agent) => agent.role === "member") ?? [];

  return (
    <div className="settings-page">
      <header className="settings-topbar">
        <button className="settings-back" onClick={() => navigate(-1)} title="Back">
          <ArrowLeft size={17} />
          <span>Back</span>
        </button>
        <div className="settings-heading">
          <h1>Multi-agent</h1>
          <p>Build teams with a leader and specialised members that delegate work to each other.</p>
        </div>
        <button className="btn primary" onClick={() => navigate(-1)}>
          Done
        </button>
      </header>

      <main className="settings-main">
        <div className="teams-inner">
          <div className="settings-page-head">
            <div>
              <h2>Multi-agent</h2>
              <p>
                Build teams with a leader and specialised members, then let a CEO agent coordinate several teams at
                once. Every agent keeps its own context and tool access.
              </p>
            </div>
            <div className="skills-actions">
              <button
                className="btn"
                onClick={() => {
                  setCeoError(null);
                  setCeoDraft(emptyCeoDraft());
                }}
              >
                <Briefcase size={15} /> Create CEO
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  setDraftError(null);
                  setDraft(emptyDraft());
                }}
              >
                <Plus size={15} /> New team
              </button>
            </div>
          </div>

          {error && <div className="error-box">{error}</div>}
          {notice && (
            <div className="skill-notice">
              <Check size={15} />
              <span>{notice}</span>
              <button type="button" className="skill-notice-close" onClick={() => setNotice(null)} title="Dismiss">
                <X size={13} />
              </button>
            </div>
          )}

          <section className="ceo-section" aria-label="CEO agents">
            <div className="ceo-section-head">
              <div>
                <h3>CEO agents</h3>
                <p>
                  A CEO gives tasks to the leaders of the teams it controls. Each leader still splits the work among
                  its own members and reports back to the CEO.
                </p>
              </div>
            </div>

            {ceos.length === 0 ? (
              <div className="ceo-empty">
                <span className="ceo-empty-icon" aria-hidden="true">
                  <Briefcase size={18} />
                </span>
                <div className="ceo-empty-copy">
                  <strong>No CEO agents yet</strong>
                  <span>Create one to run several teams from a single chat.</span>
                </div>
                <button
                  className="btn"
                  onClick={() => {
                    setCeoError(null);
                    setCeoDraft(emptyCeoDraft());
                  }}
                >
                  <Plus size={14} /> Create CEO
                </button>
              </div>
            ) : (
              <div className="ceo-grid">
                {ceos.map((ceo) => (
                  <article className="ceo-card" key={ceo.id}>
                    <div className="ceo-card-head">
                      {ceo.logo ? (
                        <img className="ceo-card-logo" src={ceo.logo} width={40} height={40} alt="" loading="lazy" />
                      ) : (
                        <span className="ceo-card-logo fallback" aria-hidden="true">
                          {initials(ceo.name)}
                        </span>
                      )}
                      <div className="ceo-card-title">
                        <div className="ceo-card-name-row">
                          <strong title={ceo.name}>{ceo.name}</strong>
                          <span className="badge ok">ceo</span>
                        </div>
                        <span className="ceo-card-sub">
                          {ceo.teams.length} team{ceo.teams.length === 1 ? "" : "s"} ·{" "}
                          {ceo.teams.reduce((count, team) => count + team.agents.length, 0)} agents
                        </span>
                      </div>
                      <div className="ceo-card-menu-wrap">
                        <button
                          type="button"
                          className={`icon-btn${ceoMenuId === ceo.id ? " active" : ""}`}
                          aria-haspopup="menu"
                          aria-expanded={ceoMenuId === ceo.id}
                          aria-label={`Options for ${ceo.name}`}
                          onClick={() => setCeoMenuId((current) => (current === ceo.id ? null : ceo.id))}
                        >
                          <MoreHorizontal size={16} />
                        </button>
                        {ceoMenuId === ceo.id && (
                          <div className="team-card-menu" role="menu">
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setCeoMenuId(null);
                                setCeoError(null);
                                setCeoDraft(ceoDraftFromCeo(ceo));
                              }}
                            >
                              <Pencil size={14} /> Edit CEO
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => void openCeoChat(ceo)}
                              disabled={ceoChatBusy === ceo.id}
                            >
                              <MessageSquare size={14} /> Open chat
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="danger"
                              onClick={() => {
                                setCeoMenuId(null);
                                setCeoDeleteError(null);
                                setCeoDeleteTarget(ceo);
                              }}
                            >
                              <Trash2 size={14} /> Delete CEO
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    <p className="ceo-card-desc">{ceo.description || "No description"}</p>

                    <div className="ceo-card-teams">
                      {ceo.teams.map((team) => (
                        <span className="team-chip" key={team.id} title={team.description}>
                          <Users size={11} /> {team.name}
                        </span>
                      ))}
                      {ceo.teams.length === 0 && <span className="ceo-card-note">No teams selected</span>}
                    </div>

                    <div className="ceo-card-actions">
                      <button
                        type="button"
                        className="btn primary"
                        onClick={() => void openCeoChat(ceo)}
                        disabled={ceoChatBusy === ceo.id || ceo.teams.length === 0}
                        title={ceo.teams.length ? "Start a new chat with this CEO" : "Select at least one team first"}
                      >
                        {ceoChatBusy === ceo.id ? <Loader2 size={14} className="spin" /> : <MessageSquare size={14} />}
                        Open chat
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          setCeoError(null);
                          setCeoDraft(ceoDraftFromCeo(ceo));
                        }}
                      >
                        <Pencil size={14} /> Edit
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          <div className="teams-section-head">
            <h3>Teams</h3>
            <p>
              Every team runs on the model and settings of your main agent. Open a chat to talk to the leader or any
              member directly — each agent keeps its own context and tool access.
            </p>
          </div>

          <div className="settings-summary">
            <div className="settings-summary-item">
              <span>Teams</span>
              <strong>{teams.length}</strong>
            </div>
            <div className="settings-summary-item">
              <span>Active</span>
              <strong>{activeCount}</strong>
            </div>
            <div className="settings-summary-item wide">
              <span>Storage</span>
              <strong>{data?.dir ?? "SQLite"}</strong>
            </div>
          </div>

          <div className="search">
            <Search size={16} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search teams, leaders or members…"
            />
            {query && (
              <button className="icon-btn" onClick={() => setQuery("")} title="Clear search">
                <X size={14} />
              </button>
            )}
          </div>

          {loading ? (
            <div className="loading-block">
              <span className="spinner" />
              <span>Loading teams…</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="skill-empty">
              <Users size={28} />
              <strong>{teams.length ? "No teams match your search" : "No multi-agent teams yet"}</strong>
              <span>
                {teams.length
                  ? "Try a different team, leader or member name."
                  : "Create a team with a leader and as many members as you need. The leader delegates tasks with delegate_task_or_send_message."}
              </span>
              {!teams.length && (
                <button className="btn primary" onClick={() => setDraft(emptyDraft())}>
                  <Plus size={15} /> Create team
                </button>
              )}
            </div>
          ) : (
            <div className="team-grid">
              {filtered.map((team) => (
                <article className="team-card" key={team.id}>
                  <div className="team-card-head">
                    {team.logo ? (
                      <img className="team-card-logo" src={team.logo} width={44} height={44} alt="" loading="lazy" />
                    ) : (
                      <span className="team-card-logo fallback" aria-hidden="true">
                        {initials(team.name)}
                      </span>
                    )}
                    <div className="team-card-title">
                      <div className="team-card-name-row">
                        <strong title={team.name}>{team.name}</strong>
                        <span className={`badge ${team.enabled ? "ok" : ""}`}>{team.enabled ? "active" : "paused"}</span>
                      </div>
                      <span className="team-card-sub">
                        {team.agents.length} agent{team.agents.length === 1 ? "" : "s"} · leader{" "}
                        {team.leader?.name ?? "—"}
                      </span>
                    </div>
                    <div className="team-card-menu-wrap">
                      <button
                        type="button"
                        className={`icon-btn${menuId === team.id ? " active" : ""}`}
                        aria-haspopup="menu"
                        aria-expanded={menuId === team.id}
                        aria-label={`Options for ${team.name}`}
                        onClick={() => setMenuId((current) => (current === team.id ? null : team.id))}
                      >
                        <MoreHorizontal size={16} />
                      </button>
                      {menuId === team.id && (
                        <div className="team-card-menu" role="menu">
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMenuId(null);
                              setDraftError(null);
                              setDraft(draftFromTeam(team));
                            }}
                          >
                            <Pencil size={14} /> Edit team
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => void toggleActive(team)}
                            disabled={busyId === team.id}
                          >
                            {team.enabled ? <PowerOff size={14} /> : <Power size={14} />}
                            {team.enabled ? "Deactivate" : "Activate"}
                          </button>
                          <button type="button" role="menuitem" onClick={() => void openChat(team)}>
                            <MessageSquare size={14} /> Open chat
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="danger"
                            onClick={() => {
                              setMenuId(null);
                              setDeleteError(null);
                              setDeleteTarget(team);
                            }}
                          >
                            <Trash2 size={14} /> Delete team
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  <p className="team-card-desc">{team.description || "No description"}</p>

                  <div className="team-card-agents">
                    {team.leader && (
                      <span className="team-chip leader" title={team.leader.description}>
                        <Crown size={11} /> {team.leader.name}
                      </span>
                    )}
                    {team.members.map((member) => (
                      <span className="team-chip" key={member.id} title={member.description}>
                        {member.name}
                      </span>
                    ))}
                  </div>

                  <div className="team-card-actions">
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => void openChat(team)}
                      disabled={busyId === team.id || !team.enabled}
                      title={team.enabled ? "Start a new chat with this team" : "Activate the team to chat"}
                    >
                      {busyId === team.id ? <Loader2 size={14} className="spin" /> : <MessageSquare size={14} />}
                      Open chat
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setDraftError(null);
                        setDraft(draftFromTeam(team));
                      }}
                    >
                      <Pencil size={14} /> Edit
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </main>

      {draft && (
        <div className="confirm-overlay" onClick={() => !draftBusy && setDraft(null)}>
          <div
            className="confirm-dialog team-dialog"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={draft.id ? "Edit multi-agent team" : "New multi-agent team"}
          >
            <div className="details-head">
              <div>
                <div className="confirm-title">{draft.id ? "Edit team" : "New multi-agent team"}</div>
                <div className="details-subtitle">
                  One leader and any number of members. Every agent gets the full tool set.
                </div>
              </div>
              <button className="icon-btn" onClick={() => setDraft(null)} disabled={draftBusy} title="Close">
                <X size={16} />
              </button>
            </div>

            <div className="team-dialog-body">
              <section className="team-dialog-section">
                <h3>Team</h3>
                <div className="team-dialog-team-head">
                  <LogoPicker
                    logo={draft.logo}
                    name={draft.name}
                    size={52}
                    onChange={(logo) => updateDraft({ logo })}
                    disabled={draftBusy}
                  />
                  <div className="team-dialog-fields">
                    <label className="field">
                      <span>Team name</span>
                      <input
                        autoFocus
                        value={draft.name}
                        onChange={(event) => updateDraft({ name: event.target.value })}
                        placeholder="Product crew"
                        disabled={draftBusy}
                      />
                    </label>
                    <label className="field">
                      <span>Description</span>
                      <input
                        value={draft.description}
                        onChange={(event) => updateDraft({ description: event.target.value })}
                        placeholder="What this team is for"
                        disabled={draftBusy}
                      />
                    </label>
                  </div>
                </div>
              </section>

              <section className="team-dialog-section">
                <h3>Team leader</h3>
                {leader && (
                  <div className="team-agent-editor">
                    <div className="team-agent-editor-head">
                      <LogoPicker
                        logo={leader.logo}
                        name={leader.name}
                        onChange={(logo) => updateAgent(leader.key, { logo })}
                        disabled={draftBusy}
                      />
                      <span className="badge ok">
                        <Crown size={11} /> leader
                      </span>
                    </div>
                    <div className="team-dialog-fields">
                      <label className="field">
                        <span>Name</span>
                        <input
                          value={leader.name}
                          onChange={(event) => updateAgent(leader.key, { name: event.target.value })}
                          placeholder="Ada"
                          disabled={draftBusy}
                        />
                      </label>
                      <label className="field">
                        <span>Description</span>
                        <input
                          value={leader.description}
                          onChange={(event) => updateAgent(leader.key, { description: event.target.value })}
                          placeholder="Plans the work and reviews results"
                          disabled={draftBusy}
                        />
                      </label>
                    </div>
                    <label className="field">
                      <span>System prompt</span>
                      <textarea
                        rows={6}
                        value={leader.systemPrompt}
                        onChange={(event) => updateAgent(leader.key, { systemPrompt: event.target.value })}
                        placeholder="You lead this team. Break the request into tasks, delegate with delegate_task_or_send_message, and report the combined result."
                        disabled={draftBusy}
                      />
                    </label>
                  </div>
                )}
              </section>

              <section className="team-dialog-section">
                <div className="team-dialog-section-head">
                  <h3>Team members</h3>
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      setDraft((current) =>
                        current ? { ...current, agents: [...current.agents, emptyMember()] } : current,
                      )
                    }
                    disabled={draftBusy}
                  >
                    <Plus size={14} /> Add team member
                  </button>
                </div>
                {members.length === 0 && (
                  <div className="hint">No members yet. A leader-only team can still chat, but cannot delegate.</div>
                )}
                {members.map((member, index) => (
                  <div className="team-agent-editor" key={member.key}>
                    <div className="team-agent-editor-head">
                      <LogoPicker
                        logo={member.logo}
                        name={member.name}
                        onChange={(logo) => updateAgent(member.key, { logo })}
                        disabled={draftBusy}
                      />
                      <span className="team-agent-index">Member {index + 1}</span>
                      <button
                        type="button"
                        className="icon-btn"
                        title="Remove member"
                        aria-label={`Remove member ${index + 1}`}
                        disabled={draftBusy}
                        onClick={() =>
                          setDraft((current) =>
                            current
                              ? { ...current, agents: current.agents.filter((agent) => agent.key !== member.key) }
                              : current,
                          )
                        }
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    <div className="team-dialog-fields">
                      <label className="field">
                        <span>Name</span>
                        <input
                          value={member.name}
                          onChange={(event) => updateAgent(member.key, { name: event.target.value })}
                          placeholder="Miles"
                          disabled={draftBusy}
                        />
                      </label>
                      <label className="field">
                        <span>Description</span>
                        <input
                          value={member.description}
                          onChange={(event) => updateAgent(member.key, { description: event.target.value })}
                          placeholder="Writes and edits the documentation"
                          disabled={draftBusy}
                        />
                      </label>
                    </div>
                    <label className="field">
                      <span>System prompt</span>
                      <textarea
                        rows={5}
                        value={member.systemPrompt}
                        onChange={(event) => updateAgent(member.key, { systemPrompt: event.target.value })}
                        placeholder="You write the documentation. Report every finished task back to the team leader."
                        disabled={draftBusy}
                      />
                    </label>
                  </div>
                ))}
              </section>

              {draftError && <div className="error-box">{draftError}</div>}
            </div>

            <div className="confirm-actions">
              <button className="btn" onClick={() => setDraft(null)} disabled={draftBusy}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void saveDraft()} disabled={draftBusy}>
                {draftBusy ? "Saving…" : draft.id ? "Save team" : "Create team"}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="confirm-overlay" onClick={() => !deleteBusy && setDeleteTarget(null)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Delete team?</div>
            <div className="confirm-text">
              “{deleteTarget.name}” and every chat started with it will be permanently deleted.
            </div>
            {deleteError && <div className="error-box">{deleteError}</div>}
            <div className="confirm-actions">
              <button className="btn" onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>
                Cancel
              </button>
              <button className="btn danger" onClick={() => void confirmDelete()} disabled={deleteBusy}>
                {deleteBusy ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
      {ceoDraft && (
        <div className="confirm-overlay" onClick={() => !ceoBusy && setCeoDraft(null)}>
          <div
            className="confirm-dialog team-dialog ceo-dialog"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={ceoDraft.id ? "Edit CEO agent" : "New CEO agent"}
          >
            <div className="details-head">
              <div>
                <div className="confirm-title">{ceoDraft.id ? "Edit CEO agent" : "New CEO agent"}</div>
                <div className="details-subtitle">
                  The CEO gives tasks to team leaders. Each leader keeps running its own members.
                </div>
              </div>
              <button className="icon-btn" onClick={() => setCeoDraft(null)} disabled={ceoBusy} title="Close">
                <X size={16} />
              </button>
            </div>

            <div className="team-dialog-body">
              <section className="team-dialog-section">
                <h3>CEO agent</h3>
                <div className="team-dialog-team-head">
                  <LogoPicker
                    logo={ceoDraft.logo}
                    name={ceoDraft.name}
                    size={52}
                    onChange={(logo) => updateCeoDraft({ logo })}
                    disabled={ceoBusy}
                  />
                  <div className="team-dialog-fields">
                    <label className="field">
                      <span>Name</span>
                      <input
                        autoFocus
                        value={ceoDraft.name}
                        onChange={(event) => updateCeoDraft({ name: event.target.value })}
                        placeholder="Nova"
                        disabled={ceoBusy}
                      />
                    </label>
                    <label className="field">
                      <span>Description</span>
                      <input
                        value={ceoDraft.description}
                        onChange={(event) => updateCeoDraft({ description: event.target.value })}
                        placeholder="Coordinates every team and reports to the user"
                        disabled={ceoBusy}
                      />
                    </label>
                  </div>
                </div>
                <label className="field">
                  <span>System prompt</span>
                  <textarea
                    rows={6}
                    value={ceoDraft.systemPrompt}
                    onChange={(event) => updateCeoDraft({ systemPrompt: event.target.value })}
                    placeholder="You are the CEO. Decide which team handles which part of the request, delegate with delegate_task_or_send_message, and report the combined result to the user."
                    disabled={ceoBusy}
                  />
                </label>
              </section>

              <section className="team-dialog-section">
                <div className="team-dialog-section-head">
                  <h3>Teams</h3>
                  <span className="ceo-team-count">
                    {ceoDraft.teamIds.length} selected
                  </span>
                </div>
                {teams.length === 0 ? (
                  <div className="hint">
                    Create a multi-agent team first — a CEO needs at least one team to delegate to.
                  </div>
                ) : (
                  <div className="ceo-team-list" role="group" aria-label="Teams this CEO controls">
                    {teams.map((team) => {
                      const checked = ceoDraft.teamIds.includes(team.id);
                      return (
                        <label key={team.id} className={`ceo-team-option${checked ? " selected" : ""}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCeoTeam(team.id)}
                            disabled={ceoBusy}
                          />
                          {team.logo ? (
                            <img className="ceo-team-logo" src={team.logo} width={28} height={28} alt="" loading="lazy" />
                          ) : (
                            <span className="ceo-team-logo fallback" aria-hidden="true">
                              {initials(team.name)}
                            </span>
                          )}
                          <span className="ceo-team-copy">
                            <span className="ceo-team-name">{team.name}</span>
                            <span className="ceo-team-meta">
                              {team.agents.length} agent{team.agents.length === 1 ? "" : "s"} · leader{" "}
                              {team.leader?.name ?? "—"}
                            </span>
                          </span>
                          {checked && <Check size={14} className="ceo-team-check" aria-hidden="true" />}
                        </label>
                      );
                    })}
                  </div>
                )}
                {ceoDraft.teamIds.length === 0 && teams.length > 0 && (
                  <div className="hint">Select at least one team.</div>
                )}
              </section>

              {ceoError && <div className="error-box">{ceoError}</div>}
            </div>

            <div className="confirm-actions">
              <button className="btn" onClick={() => setCeoDraft(null)} disabled={ceoBusy}>
                Cancel
              </button>
              <button
                className="btn primary"
                onClick={() => void saveCeo()}
                disabled={ceoBusy || ceoDraft.teamIds.length === 0}
              >
                {ceoBusy ? "Saving…" : ceoDraft.id ? "Save CEO" : "Create CEO"}
              </button>
            </div>
          </div>
        </div>
      )}

      {ceoDeleteTarget && (
        <div className="confirm-overlay" onClick={() => !ceoDeleteBusy && setCeoDeleteTarget(null)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Delete CEO agent?</div>
            <div className="confirm-text">
              “{ceoDeleteTarget.name}” and every chat started with it will be permanently deleted. The teams it
              coordinates are kept.
            </div>
            {ceoDeleteError && <div className="error-box">{ceoDeleteError}</div>}
            <div className="confirm-actions">
              <button className="btn" onClick={() => setCeoDeleteTarget(null)} disabled={ceoDeleteBusy}>
                Cancel
              </button>
              <button className="btn danger" onClick={() => void confirmCeoDelete()} disabled={ceoDeleteBusy}>
                {ceoDeleteBusy ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
