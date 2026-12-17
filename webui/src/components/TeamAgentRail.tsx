import { useCallback, useEffect, useState } from "react";
import { Briefcase, ChevronRight, Crown, Loader2, Users } from "lucide-react";
import type { TeamAgentStatus, TeamAgentSummary, TeamChatView } from "../lib/types.ts";

const STATUS_LABEL: Record<TeamAgentStatus, string> = {
  idle: "Idle",
  running: "Working",
  error: "Failed",
  aborted: "Stopped",
  interrupted: "Interrupted",
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function AgentAvatar({ agent, size = 30 }: { agent: TeamAgentSummary; size?: number }) {
  if (agent.logo) {
    return (
      <img className="team-agent-avatar" src={agent.logo} width={size} height={size} alt="" loading="lazy" />
    );
  }
  return (
    <span
      className="team-agent-avatar fallback"
      style={{ width: size, height: size, fontSize: size * 0.36 }}
      aria-hidden="true"
    >
      {initials(agent.name)}
    </span>
  );
}

function AgentRow({
  agent,
  active,
  status,
  onSelect,
  nested,
  expandable,
  expanded,
  subtitle,
}: {
  agent: TeamAgentSummary;
  active: boolean;
  status: TeamAgentStatus;
  onSelect: () => void;
  nested?: boolean;
  expandable?: boolean;
  expanded?: boolean;
  subtitle?: string;
}) {
  const working = status === "running";
  return (
    <button
      type="button"
      className={`team-agent-row${active ? " active" : ""}${nested ? " nested" : ""}`}
      onClick={onSelect}
      disabled={!agent.chatAgentId}
      aria-current={active ? "true" : undefined}
      aria-expanded={expandable ? Boolean(expanded) : undefined}
      title={agent.description}
    >
      <AgentAvatar agent={agent} size={nested ? 24 : 30} />
      <span className="team-agent-copy">
        <span className="team-agent-name">
          {agent.name}
          {agent.role === "leader" && <Crown size={11} className="team-agent-crown" aria-hidden="true" />}
          {agent.role === "ceo" && <Briefcase size={11} className="team-agent-crown" aria-hidden="true" />}
        </span>
        <span className={`team-agent-status ${status}`}>
          {working ? <Loader2 size={10} className="spin" aria-hidden="true" /> : <span className="team-agent-dot" />}
          {working && agent.pendingTask
            ? "Working · report due"
            : subtitle ?? STATUS_LABEL[status] ?? status}
        </span>
      </span>
      {agent.pendingTask && !working && <span className="team-agent-task" aria-label="Task awaiting report" />}
      {expandable && (
        <ChevronRight
          size={13}
          className={`team-agent-chevron${expanded ? " open" : ""}`}
          aria-hidden="true"
        />
      )}
    </button>
  );
}

/**
 * Left rail of a multi-agent chat.
 *
 * A team chat lists its leader and members. A CEO chat lists the CEO, then only the team leaders;
 * opening a leader reveals that team's members, so the hierarchy stays readable however many teams
 * the CEO coordinates.
 */
export function TeamAgentRail({
  view,
  activeAgentId,
  statuses,
  onSelect,
  collapsed,
}: {
  view: TeamChatView;
  activeAgentId: string | null;
  statuses: Record<string, TeamAgentStatus>;
  onSelect: (chatAgentId: string) => void;
  collapsed?: boolean;
}) {
  const [openTeams, setOpenTeams] = useState<Record<string, boolean>>({});
  const statusOf = (agent: TeamAgentSummary) => statuses[agent.agentId] ?? agent.status;

  const activeTeamId =
    view.agents.find((agent) => agent.chatAgentId === activeAgentId)?.teamId ?? null;

  // Opening a leader from chat (or landing on a member) keeps its team expanded.
  useEffect(() => {
    if (!activeTeamId) return;
    setOpenTeams((current) => (current[activeTeamId] ? current : { ...current, [activeTeamId]: true }));
  }, [activeTeamId]);

  const toggleTeam = useCallback((teamId: string) => {
    setOpenTeams((current) => ({ ...current, [teamId]: !current[teamId] }));
  }, []);

  if (collapsed) return null;

  const ceo = view.ceo ?? null;
  const team = view.team ?? null;

  if (ceo) {
    const leaders = view.agents.filter((agent) => agent.role === "leader");
    const membersOf = (teamId: string | null) =>
      view.agents.filter((agent) => agent.role === "member" && agent.teamId === teamId);

    return (
      <aside className="team-rail" aria-label="Multi-agent organisation">
        <div className="team-rail-head">
          {ceo.logo ? (
            <img className="team-rail-logo" src={ceo.logo} width={26} height={26} alt="" />
          ) : (
            <span className="team-rail-logo fallback" aria-hidden="true">
              <Briefcase size={14} />
            </span>
          )}
          <div className="team-rail-title">
            <strong title={ceo.name}>{ceo.name}</strong>
            <span>
              {ceo.teams.length} team{ceo.teams.length === 1 ? "" : "s"} · {view.agents.length} agents
            </span>
          </div>
        </div>

        <div className="team-rail-scroll">
          <div className="team-rail-section">CEO</div>
          {view.agents
            .filter((agent) => agent.role === "ceo")
            .map((agent) => (
              <AgentRow
                key={agent.agentId}
                agent={agent}
                active={agent.chatAgentId === activeAgentId}
                status={statusOf(agent)}
                subtitle="Coordinates every team"
                onSelect={() => onSelect(agent.chatAgentId)}
              />
            ))}

          <div className="team-rail-section">Team leaders</div>
          {leaders.length === 0 && <div className="team-rail-empty">This CEO has no team leaders yet.</div>}
          {leaders.map((leader) => {
            const open = Boolean(openTeams[leader.teamId ?? ""]);
            const members = membersOf(leader.teamId);
            return (
              <div className="team-rail-group" key={leader.agentId}>
                <AgentRow
                  agent={leader}
                  active={leader.chatAgentId === activeAgentId}
                  status={statusOf(leader)}
                  expandable={members.length > 0}
                  expanded={open}
                  subtitle={`${STATUS_LABEL[statusOf(leader)] ?? statusOf(leader)} · ${leader.teamName ?? "Team"}`}
                  onSelect={() => {
                    if (members.length) toggleTeam(leader.teamId ?? "");
                    onSelect(leader.chatAgentId);
                  }}
                />
                {open &&
                  members.map((member) => (
                    <AgentRow
                      key={member.agentId}
                      agent={member}
                      nested
                      active={member.chatAgentId === activeAgentId}
                      status={statusOf(member)}
                      onSelect={() => onSelect(member.chatAgentId)}
                    />
                  ))}
              </div>
            );
          })}
        </div>
      </aside>
    );
  }

  const leader = team ? (view.agents.find((agent) => agent.role === "leader") ?? null) : null;
  const members = view.agents.filter((agent) => agent.role === "member");

  return (
    <aside className="team-rail" aria-label="Team agents">
      <div className="team-rail-head">
        {team?.logo ? (
          <img className="team-rail-logo" src={team.logo} width={26} height={26} alt="" />
        ) : (
          <span className="team-rail-logo fallback" aria-hidden="true">
            <Users size={14} />
          </span>
        )}
        <div className="team-rail-title">
          <strong title={team?.name ?? "Team"}>{team?.name ?? "Team"}</strong>
          <span>{view.agents.length} agents</span>
        </div>
      </div>

      <div className="team-rail-scroll">
        <div className="team-rail-section">Team Leader</div>
        {leader && (
          <AgentRow
            agent={leader}
            active={leader.chatAgentId === activeAgentId}
            status={statusOf(leader)}
            onSelect={() => onSelect(leader.chatAgentId)}
          />
        )}

        <div className="team-rail-section">Members</div>
        {members.length === 0 && <div className="team-rail-empty">This team has no members yet.</div>}
        {members.map((agent) => (
          <AgentRow
            key={agent.agentId}
            agent={agent}
            active={agent.chatAgentId === activeAgentId}
            status={statusOf(agent)}
            onSelect={() => onSelect(agent.chatAgentId)}
          />
        ))}
      </div>
    </aside>
  );
}
