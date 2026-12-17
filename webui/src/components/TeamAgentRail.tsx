import { Crown, Loader2, Users } from "lucide-react";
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
      <img
        className="team-agent-avatar"
        src={agent.logo}
        width={size}
        height={size}
        alt=""
        loading="lazy"
      />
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
}: {
  agent: TeamAgentSummary;
  active: boolean;
  status: TeamAgentStatus;
  onSelect: () => void;
}) {
  const working = status === "running";
  return (
    <button
      type="button"
      className={`team-agent-row${active ? " active" : ""}`}
      onClick={onSelect}
      disabled={!agent.chatAgentId}
      aria-current={active ? "true" : undefined}
      title={agent.description}
    >
      <AgentAvatar agent={agent} />
      <span className="team-agent-copy">
        <span className="team-agent-name">
          {agent.name}
          {agent.role === "leader" && <Crown size={11} className="team-agent-crown" aria-hidden="true" />}
        </span>
        <span className={`team-agent-status ${status}`}>
          {working ? <Loader2 size={10} className="spin" aria-hidden="true" /> : <span className="team-agent-dot" />}
          {working && agent.pendingTask ? "Working · report due" : STATUS_LABEL[status] ?? status}
        </span>
      </span>
      {agent.pendingTask && !working && <span className="team-agent-task" aria-label="Task awaiting report" />}
    </button>
  );
}

/** Left rail of a multi-agent chat: the leader first, then every member of the team. */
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
  const leader = view.agents.find((agent) => agent.role === "leader") ?? null;
  const members = view.agents.filter((agent) => agent.role === "member");
  const statusOf = (agent: TeamAgentSummary) => statuses[agent.agentId] ?? agent.status;

  if (collapsed) return null;

  return (
    <aside className="team-rail" aria-label="Team agents">
      <div className="team-rail-head">
        {view.team.logo ? (
          <img className="team-rail-logo" src={view.team.logo} width={26} height={26} alt="" />
        ) : (
          <span className="team-rail-logo fallback" aria-hidden="true">
            <Users size={14} />
          </span>
        )}
        <div className="team-rail-title">
          <strong title={view.team.name}>{view.team.name}</strong>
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
