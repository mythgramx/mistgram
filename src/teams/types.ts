export type TeamAgentRole = "leader" | "member";

/**
 * Who a conversation belongs to. A team chat has a leader and its members; a CEO chat adds the
 * CEO on top, whose delegation targets are the leaders of the teams it controls.
 */
export type TeamChatAgentRole = TeamAgentRole | "ceo";

/** Live status of one agent conversation inside a team chat. */
export type TeamAgentStatus = "idle" | "running" | "error" | "aborted" | "interrupted";

export interface TeamRecord {
  id: string;
  name: string;
  description: string;
  /** Absolute path of the uploaded logo, or null. */
  logo: string | null;
  /** Only an active team can start new chats. */
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface TeamAgentRecord {
  id: string;
  teamId: string;
  role: TeamAgentRole;
  name: string;
  description: string;
  systemPrompt: string;
  logo: string | null;
  position: number;
  createdAt: number;
  updatedAt: number;
}

export interface TeamView extends TeamRecord {
  agents: TeamAgentRecord[];
  leader: TeamAgentRecord | null;
  members: TeamAgentRecord[];
}

export interface TeamChatRecord {
  id: string;
  teamId: string;
  leaderId: string;
  createdAt: number;
  updatedAt: number;
}

export interface TeamAgentChatRecord {
  id: string;
  chatId: string;
  agentId: string;
  role: TeamChatAgentRole;
  status: TeamAgentStatus;
  workspace: string;
  providerId: string | null;
  modelId: string | null;
  contextWindow: number | null;
  createdAt: number;
  updatedAt: number;
  lastSeq: number;
  persistedSeq: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  contextTokens: number;
  error: string | null;
  /** Agent chat id that expects a report from this agent, set when a task is delegated. */
  pendingReportTo: string | null;
  /** The delegated task text, used for the report reminder. */
  pendingTask: string | null;
}

/** One row of the team roster as the UI and the team tools see it. */
export interface TeamAgentSummary {
  /** Team agent id (`agent_…`) or the CEO id (`ceo_…`), stable for the life of the team. */
  agentId: string;
  /** Per-chat conversation id (`tchat_…`). */
  chatAgentId: string;
  name: string;
  role: TeamChatAgentRole;
  description: string;
  logo: string | null;
  /** Team this agent belongs to. Null for the CEO, whose scope is the whole organisation. */
  teamId: string | null;
  teamName: string | null;
  teamLogo: string | null;
  /** How many agents that team has (leader included), so a CEO can see the size it delegates to. */
  teamSize: number;
  status: TeamAgentStatus;
  running: boolean;
  pendingTask: boolean;
  contextTokens: number;
  contextWindow: number | null;
  updatedAt: number;
}

export interface TeamAgentInput {
  /** Kept when editing an existing agent, so its conversations stay linked. */
  id?: string;
  role: TeamAgentRole;
  name: string;
  description: string;
  systemPrompt: string;
  logo?: string | null;
}

export interface TeamChatView {
  session: Record<string, unknown>;
  chat: TeamChatRecord | CeoChatRecord;
  agents: TeamAgentSummary[];
  /** Set on a team chat. */
  team?: TeamView | null;
  /** Set on a CEO chat: the agent that coordinates the selected teams. */
  ceo?: CeoRecord | null;
  /** Set on a CEO chat: every team the CEO controls, in selection order. */
  teams?: TeamView[];
}

/** Delivered message between two agents of one team. */
export interface TeamDelivery {
  agentId: string;
  name: string;
  status: TeamAgentStatus;
  delivered: "started" | "notified";
}

/** What the three team tools are allowed to do, injected through ToolContext. */
export interface TeamToolRuntime {
  chatId: string;
  agentId: string;
  agentName: string;
  role: TeamChatAgentRole;
  /** Team name for a team chat, organisation label for a CEO chat. */
  teamName: string;
  roster(): Promise<TeamAgentSummary[]>;
  statuses(agentIds: string[]): Promise<TeamAgentSummary[]>;
  deliver(messages: { agent_id: string; message: string }[]): Promise<TeamDelivery[]>;
}

// ---- CEO -----------------------------------------------------------------

/**
 * A CEO agent coordinates whole teams: its delegation targets are the leaders of the teams it
 * was given, and each leader keeps running its own members exactly as in a team chat.
 */
export interface CeoRecord {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  logo: string | null;
  createdAt: number;
  updatedAt: number;
  /** Teams this CEO controls, in selection order. */
  teams: TeamView[];
}

export interface CeoInput {
  name: string;
  description: string;
  systemPrompt: string;
  logo?: string | null;
  teamIds: string[];
}

export interface CeoChatRecord {
  id: string;
  ceoId: string;
  createdAt: number;
  updatedAt: number;
}

/** Tools only a team agent may call. They are never offered outside a team run. */
export const TEAM_TOOL_NAMES = new Set([
  "delegate_task_or_send_message",
  "get_team_members_status",
  "list_agent_team_members",
]);

export const TEAM_NAME_MAX = 120;
export const TEAM_DESCRIPTION_MAX = 2000;
export const TEAM_PROMPT_MAX = 60_000;
export const TEAM_AGENTS_MAX = 64;
export const TEAM_LOGO_MAX_BYTES = 4 * 1024 * 1024;

export function isTeamAgentRole(value: unknown): value is TeamAgentRole {
  return value === "leader" || value === "member";
}

function text(value: unknown): string {
  return typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "";
}

export function normalizeTeamName(value: unknown): string {
  const name = text(value).replace(/\s+/g, " ");
  if (!name) throw new Error("Give the multi-agent team a name.");
  if (name.length > TEAM_NAME_MAX) throw new Error(`The team name must be ${TEAM_NAME_MAX} characters or fewer.`);
  return name;
}

export function normalizeTeamDescription(value: unknown, required = false): string {
  const description = text(value).replace(/[ \t]+/g, " ");
  if (required && !description) throw new Error("Add a short description so the team is easy to recognise.");
  if (description.length > TEAM_DESCRIPTION_MAX) {
    throw new Error(`The description must be ${TEAM_DESCRIPTION_MAX} characters or fewer.`);
  }
  return description;
}

export function normalizeAgentName(value: unknown, role: TeamAgentRole): string {
  const name = text(value).replace(/\s+/g, " ");
  if (!name) throw new Error(`Give the ${role} a name.`);
  if (name.length > TEAM_NAME_MAX) throw new Error(`The ${role} name must be ${TEAM_NAME_MAX} characters or fewer.`);
  return name;
}

export function normalizeAgentDescription(value: unknown, role: TeamAgentRole): string {
  const description = text(value).replace(/[ \t]+/g, " ");
  if (!description) throw new Error(`Describe what the ${role} is responsible for.`);
  if (description.length > TEAM_DESCRIPTION_MAX) {
    throw new Error(`The ${role} description must be ${TEAM_DESCRIPTION_MAX} characters or fewer.`);
  }
  return description;
}

export function normalizeAgentPrompt(value: unknown, role: TeamAgentRole): string {
  const prompt = text(value);
  if (!prompt) throw new Error(`Write a system prompt for the ${role}.`);
  if (prompt.length > TEAM_PROMPT_MAX) throw new Error(`The ${role} system prompt is too long.`);
  return prompt;
}

/**
 * Validate a team payload: exactly one leader, at least one member, unique names, and no
 * duplicate ids. Returns normalized agents in display order (leader first).
 */
export function normalizeTeamAgents(raw: unknown): TeamAgentInput[] {
  if (!Array.isArray(raw)) throw new Error("agents must be an array with a leader and its members.");
  if (!raw.length) throw new Error("Add a team leader and at least one team member.");
  if (raw.length > TEAM_AGENTS_MAX) throw new Error(`A team can have at most ${TEAM_AGENTS_MAX} agents.`);

  const agents: TeamAgentInput[] = raw.map((entry) => {
    const value = (entry ?? {}) as Record<string, unknown>;
    if (!isTeamAgentRole(value.role)) throw new Error('Each agent needs a role: "leader" or "member".');
    return {
      ...(typeof value.id === "string" && value.id.trim() ? { id: value.id.trim() } : {}),
      role: value.role,
      name: normalizeAgentName(value.name, value.role),
      description: normalizeAgentDescription(value.description, value.role),
      systemPrompt: normalizeAgentPrompt(value.systemPrompt, value.role),
      logo: typeof value.logo === "string" && value.logo.trim() ? value.logo.trim() : null,
    };
  });

  const leaders = agents.filter((agent) => agent.role === "leader");
  if (leaders.length !== 1) throw new Error("A team needs exactly one leader.");
  const names = new Set<string>();
  for (const agent of agents) {
    const key = agent.name.toLowerCase();
    if (names.has(key)) throw new Error(`Two agents cannot share the name “${agent.name}”.`);
    names.add(key);
  }
  const ids = new Set<string>();
  for (const agent of agents) {
    if (!agent.id) continue;
    if (ids.has(agent.id)) throw new Error(`Duplicate agent id: ${agent.id}`);
    ids.add(agent.id);
  }

  return [leaders[0], ...agents.filter((agent) => agent.role === "member")];
}

// ---- CEO input -----------------------------------------------------------

export function normalizeCeoName(value: unknown): string {
  const name = text(value).replace(/\s+/g, " ");
  if (!name) throw new Error("Give the CEO agent a name.");
  if (name.length > TEAM_NAME_MAX) throw new Error(`The CEO name must be ${TEAM_NAME_MAX} characters or fewer.`);
  return name;
}

export function normalizeCeoDescription(value: unknown): string {
  const description = text(value).replace(/[ \t]+/g, " ");
  if (!description) throw new Error("Describe what this CEO agent is responsible for.");
  if (description.length > TEAM_DESCRIPTION_MAX) {
    throw new Error(`The CEO description must be ${TEAM_DESCRIPTION_MAX} characters or fewer.`);
  }
  return description;
}

export function normalizeCeoPrompt(value: unknown): string {
  const prompt = text(value);
  if (!prompt) throw new Error("Write a system prompt for the CEO agent.");
  if (prompt.length > TEAM_PROMPT_MAX) throw new Error("The CEO system prompt is too long.");
  return prompt;
}

/** Teams a CEO controls: at least one, no duplicates, order preserved. */
export function normalizeCeoTeamIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("Select at least one multi-agent team for this CEO.");
  const ids = [...new Set(value.map((entry) => (typeof entry === "string" ? entry.trim() : "")).filter(Boolean))];
  if (!ids.length) throw new Error("Select at least one multi-agent team for this CEO.");
  return ids;
}

/**
 * Who answers whom. `down` means the sender hands work out (the recipient owes a report), `up`
 * means the sender is reporting to whoever delegated to it, `peer` is plain communication.
 */
export function delegationDirection(
  from: TeamChatAgentRole,
  to: TeamChatAgentRole,
): "down" | "up" | "peer" {
  if (from === to) return "peer";
  if (from === "ceo") return "down";
  if (to === "ceo") return "up";
  return from === "leader" && to === "member" ? "down" : "up";
}

/**
 * A delegated task counts as reported when the member messaged the leader after the delegation.
 * The reminder fires once: the manager clears `pendingReportTo` before nudging.
 */
export function shouldRemindReport(input: {
  pendingReportTo: string | null;
  reportedSinceDelegate: boolean;
  status: TeamAgentStatus;
}): boolean {
  if (!input.pendingReportTo) return false;
  if (input.reportedSinceDelegate) return false;
  return input.status === "idle" || input.status === "error" || input.status === "aborted";
}

/** The reminder sent to a member that finished a delegated task without reporting it. */
export function reportReminder(
  delegatorName: string,
  task: string | null,
  delegatorLabel = "the team leader",
): string {
  const clipped = task ? task.replace(/\s+/g, " ").trim().slice(0, 400) : "";
  return [
    `[System] You finished the task delegated by ${delegatorLabel} (${delegatorName}) without reporting back.`,
    clipped ? `Task: ${clipped}` : "",
    `Use delegate_task_or_send_message to send your result, findings and any blockers to ${delegatorLabel} (${delegatorName}) now, then end your turn. Do not poll or wait — that agent will message you again if it needs more.`,
  ]
    .filter(Boolean)
    .join("\n");
}
