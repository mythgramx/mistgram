import { datadir } from "../datadir/index.ts";
import { db } from "../db/index.ts";
import { repo } from "../db/repo.ts";
import { Agent, type AgentOptions } from "../agents/agent.ts";
import { getModels, resolveProvider } from "../providers/service.ts";
import type { ModelInfo } from "../providers/types.ts";
import { publish } from "../session/bus.ts";
import {
  eventsToConversation,
  materialize,
  readContextState,
  withPendingTail,
  type Attachment,
  type MessageView,
  type SessionStatus,
} from "../session/events.ts";
import { mergeRows } from "../session/session.ts";
import { listAttachedFiles } from "../attachments/index.ts";
import { killSessionShells } from "../tools/index.ts";
import { createLogger } from "../util/logger.ts";
import { TeamAgentChat } from "./chat.ts";
import {
  createCeoChat,
  createTeamAgentChat,
  createTeamChat,
  ensureTeamsStore,
  findTeamAgentChat,
  getCeo,
  getCeoChat,
  getTeam,
  getTeamAgentChat,
  getTeamChat,
  listTeamAgentChats,
  markRunningTeamAgentsInterrupted,
  newTeamChatId,
  updateTeamAgentChat,
  updateTeamAgentChats,
  clearTeamAgentEvents,
} from "./store.ts";
import {
  delegationDirection,
  reportReminder,
  shouldRemindReport,
  type CeoRecord,
  type TeamAgentChatRecord,
  type TeamAgentRecord,
  type TeamAgentStatus,
  type TeamAgentSummary,
  type TeamChatAgentRole,
  type TeamChatView,
  type TeamDelivery,
  type TeamToolRuntime,
  type TeamView,
} from "./types.ts";

const log = createLogger("teams");
const FLUSH_INTERVAL_MS = 2000;
const EVENT_LIMIT = 500_000;

interface RunState {
  promise: Promise<void>;
}

/** A resolved agent definition, independent of whether it comes from a team or a CEO record. */
interface ResolvedAgent {
  id: string;
  name: string;
  systemPrompt: string;
  role: TeamChatAgentRole;
}

class TeamChatManager {
  private chats = new Map<string, TeamAgentChat>();
  /** One in-flight load per agent chat id: concurrent callers must share one object. */
  private loads = new Map<string, Promise<TeamAgentChat | null>>();
  private runs = new Map<string, RunState>();
  private reportSweeps = new Map<string, ReturnType<typeof setTimeout>>();
  private flushTimer: NodeJS.Timeout | null = null;
  private lastPersistedStatus = new Map<string, string>();

  async init() {
    await ensureTeamsStore();
    const interrupted = await markRunningTeamAgentsInterrupted();
    for (const chatId of new Set(interrupted)) {
      publish({ type: "team_chat", sessionId: chatId, status: "idle" });
    }
    if (interrupted.length) log.info(`marked ${interrupted.length} team agent chat(s) as interrupted after restart`);
    this.flushTimer = setInterval(() => void this.flushAll(), FLUSH_INTERVAL_MS);
    this.flushTimer.unref?.();
  }

  // ---- chats -------------------------------------------------------------

  async createChat(teamId: string): Promise<TeamChatView> {
    const team = await getTeam(teamId);
    if (!team) throw new Error("Multi-agent team not found.");
    if (!team.enabled) throw new Error("Activate this multi-agent team before starting a chat.");
    const leader = team.leader;
    if (!leader) throw new Error("This multi-agent team has no leader. Add one before starting a chat.");

    const workspace = (await repo.getSetting("default_workspace")) ?? datadir.defaultWorkspace;
    const providerId = await repo.getSetting("default_provider");
    const modelId = await repo.getSetting("default_model");
    let contextWindow: number | null = null;
    if (providerId && modelId) {
      const models = await getModels(providerId).catch(() => []);
      contextWindow = models.find((model) => model.id === modelId)?.contextWindow ?? null;
    }

    const chatId = newTeamChatId();
    const now = Date.now();
    await db.exec(
      `INSERT INTO sessions(id,title,workspace,status,provider_id,model_id,team_id,created_at,updated_at,last_seq,persisted_seq,context_window)
       VALUES (?,?,?,?,?,?,?,?,?,0,0,?)`,
      [chatId, "New chat", workspace, "idle", providerId, modelId, teamId, now, now, contextWindow],
    );
    await createTeamChat({ chatId, teamId, leaderId: leader.id });
    for (const agent of team.agents) {
      await createTeamAgentChat({
        chatId,
        agentId: agent.id,
        role: agent.role,
        workspace,
        providerId,
        modelId,
        contextWindow,
      });
    }

    publish({ type: "session_created", sessionId: chatId });
    void this.broadcastList();
    const view = await this.getChat(chatId);
    if (!view) throw new Error("Could not create the multi-agent chat.");
    return view;
  }

  /**
   * Create a chat for a CEO agent: one conversation for the CEO plus the full roster of every team
   * it controls, so the user can open any leader or member and read the work as it happens.
   */
  async createCeoChat(ceoId: string): Promise<TeamChatView> {
    const ceo = await getCeo(ceoId);
    if (!ceo) throw new Error("CEO agent not found.");
    const teams = ceo.teams.filter((team) => team.leader);
    if (!teams.length) {
      throw new Error("Add a leader to at least one of this CEO's teams before starting a chat.");
    }

    const workspace = (await repo.getSetting("default_workspace")) ?? datadir.defaultWorkspace;
    const providerId = await repo.getSetting("default_provider");
    const modelId = await repo.getSetting("default_model");
    let contextWindow: number | null = null;
    if (providerId && modelId) {
      const models = await getModels(providerId).catch(() => []);
      contextWindow = models.find((model) => model.id === modelId)?.contextWindow ?? null;
    }

    const chatId = newTeamChatId();
    const now = Date.now();
    await db.exec(
      `INSERT INTO sessions(id,title,workspace,status,provider_id,model_id,ceo_id,created_at,updated_at,last_seq,persisted_seq,context_window)
       VALUES (?,?,?,?,?,?,?,?,?,0,0,?)`,
      [chatId, "New chat", workspace, "idle", providerId, modelId, ceoId, now, now, contextWindow],
    );
    await createCeoChat({ chatId, ceoId });
    await createTeamAgentChat({
      chatId,
      agentId: ceo.id,
      role: "ceo",
      workspace,
      providerId,
      modelId,
      contextWindow,
    });
    for (const team of teams) {
      for (const agent of team.agents) {
        await createTeamAgentChat({
          chatId,
          agentId: agent.id,
          role: agent.role,
          workspace,
          providerId,
          modelId,
          contextWindow,
        });
      }
    }

    publish({ type: "session_created", sessionId: chatId });
    void this.broadcastList();
    const view = await this.getChat(chatId);
    if (!view) throw new Error("Could not create the multi-agent chat.");
    return view;
  }

  async getChat(chatId: string): Promise<TeamChatView | null> {
    const row = await repo.getSession(chatId);
    if (!row) return null;

    const chat = await getTeamChat(chatId);
    if (chat) {
      const team = await getTeam(chat.teamId);
      if (!team) return null;
      const agents = await this.roster(chatId);
      return { session: this.sessionMeta(row, agents), team, chat, agents };
    }

    const ceoChat = await getCeoChat(chatId);
    if (!ceoChat) return null;
    const ceo = await getCeo(ceoChat.ceoId);
    if (!ceo) return null;
    const agents = await this.roster(chatId);
    return { session: this.sessionMeta(row, agents), ceo, teams: ceo.teams, chat: ceoChat, agents };
  }

  /** Session-shaped metadata so the existing chat UI can render a team chat unchanged. */
  private sessionMeta(row: Awaited<ReturnType<typeof repo.getSession>>, agents: TeamAgentSummary[]) {
    if (!row) return {};
    const running = agents.some((agent) => agent.running);
    const status: SessionStatus = running ? "running" : ((row.status as SessionStatus) ?? "idle");
    return {
      id: row.id,
      title: row.title,
      workspace: row.workspace,
      status,
      providerId: row.provider_id,
      modelId: row.model_id,
      customAgent: null,
      teamId: row.team_id ?? null,
      ceoId: row.ceo_id ?? null,
      contextWindow: row.context_window,
      archived: row.archived === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastSeq: 0,
      persistedSeq: 0,
      usage: { prompt: row.prompt_tokens, completion: row.completion_tokens, total: row.total_tokens },
      contextTokens: row.context_tokens ?? 0,
      contextBeforeTokens: 0,
      contextBusy: false,
      contextAction: null,
      contextLast: null,
      running,
      queued: 0,
      queuedMessages: [],
      attachedFiles: [],
    };
  }

  /**
   * Who an agent may talk to.
   *
   * A team chat exposes the whole team. A CEO chat is scoped by the caller: the CEO sees the
   * leaders of the teams it controls, while a leader or member only sees its own team. Without a
   * caller id the roster is the full organisation, which is what the UI renders.
   */
  async roster(chatId: string, forAgentId?: string): Promise<TeamAgentSummary[]> {
    const agentChats = await listTeamAgentChats(chatId);
    const byAgent = new Map(agentChats.map((agentChat) => [agentChat.agentId, agentChat]));

    const teamChat = await getTeamChat(chatId);
    if (teamChat) {
      const team = await getTeam(teamChat.teamId);
      if (!team) return [];
      return team.agents.map((agent) => this.summary(agent, byAgent.get(agent.id) ?? null, team));
    }

    const ceoChat = await getCeoChat(chatId);
    if (!ceoChat) return [];
    const ceo = await getCeo(ceoChat.ceoId);
    if (!ceo) return [];

    if (!forAgentId) {
      const everyone = ceo.teams.flatMap((team) =>
        team.agents.map((agent) => this.summary(agent, byAgent.get(agent.id) ?? null, team)),
      );
      return [this.ceoSummary(ceo, byAgent.get(ceo.id) ?? null), ...everyone];
    }

    if (forAgentId === ceo.id) {
      return ceo.teams.flatMap((team) => {
        const leader = team.leader;
        return leader ? [this.summary(leader, byAgent.get(leader.id) ?? null, team)] : [];
      });
    }

    const owner = ceo.teams.find((team) => team.agents.some((agent) => agent.id === forAgentId));
    if (!owner) return [];
    const entries = owner.agents.map((agent) => this.summary(agent, byAgent.get(agent.id) ?? null, owner));
    // A leader reports the combined result to the CEO that delegated to it, so the CEO stays
    // reachable from the leader's roster.
    if (owner.leader?.id === forAgentId) {
      entries.push(this.ceoSummary(ceo, byAgent.get(ceo.id) ?? null));
    }
    return entries;
  }

  private ceoSummary(ceo: CeoRecord, agentChat: TeamAgentChatRecord | null): TeamAgentSummary {
    const live = agentChat ? this.chats.get(agentChat.id) : null;
    const status = (live?.status ?? agentChat?.status ?? "idle") as TeamAgentStatus;
    return {
      agentId: ceo.id,
      chatAgentId: agentChat?.id ?? "",
      name: ceo.name,
      role: "ceo",
      description: ceo.description,
      logo: ceo.logo,
      teamId: null,
      teamName: null,
      teamLogo: null,
      teamSize: 1,
      status,
      running: this.isRunning(agentChat?.id ?? ""),
      pendingTask: Boolean(live?.pendingReportTo ?? agentChat?.pendingReportTo),
      contextTokens: live?.contextTokens ?? agentChat?.contextTokens ?? 0,
      contextWindow: live?.contextWindow ?? agentChat?.contextWindow ?? null,
      updatedAt: live?.updatedAt ?? agentChat?.updatedAt ?? 0,
    };
  }

  private summary(
    agent: TeamAgentRecord,
    agentChat: TeamAgentChatRecord | null,
    team: TeamView | null,
  ): TeamAgentSummary {
    const live = agentChat ? this.chats.get(agentChat.id) : null;
    const status = (live?.status ?? agentChat?.status ?? "idle") as TeamAgentStatus;
    return {
      agentId: agent.id,
      chatAgentId: agentChat?.id ?? "",
      name: agent.name,
      role: agent.role,
      description: agent.description,
      logo: agent.logo,
      teamId: team?.id ?? null,
      teamName: team?.name ?? null,
      teamLogo: team?.logo ?? null,
      teamSize: team ? Math.max(team.agents.length, 1) : 0,
      status,
      running: this.isRunning(agentChat?.id ?? ""),
      pendingTask: Boolean(live?.pendingReportTo ?? agentChat?.pendingReportTo),
      contextTokens: live?.contextTokens ?? agentChat?.contextTokens ?? 0,
      contextWindow: live?.contextWindow ?? agentChat?.contextWindow ?? null,
      updatedAt: live?.updatedAt ?? agentChat?.updatedAt ?? 0,
    };
  }

  private isRunning(chatAgentId: string): boolean {
    return this.runs.has(chatAgentId);
  }

  // ---- agent conversations ----------------------------------------------

  async getOrLoad(chatAgentId: string): Promise<TeamAgentChat | null> {
    const existing = this.chats.get(chatAgentId);
    if (existing) return existing;
    const inFlight = this.loads.get(chatAgentId);
    if (inFlight) return inFlight;
    const load = this.loadChat(chatAgentId).finally(() => this.loads.delete(chatAgentId));
    this.loads.set(chatAgentId, load);
    return load;
  }

  private async loadChat(chatAgentId: string): Promise<TeamAgentChat | null> {
    const row = await getTeamAgentChat(chatAgentId);
    if (!row) return null;
    const [events, agent, attached] = await Promise.all([
      db.all<{ seq: number; type: string; data: string; ts: number }>(
        "SELECT seq, type, data, ts FROM team_agent_events WHERE chat_agent_id = ? ORDER BY seq ASC LIMIT ?",
        [chatAgentId, EVENT_LIMIT],
      ),
      this.resolveAgent(row),
      listAttachedFiles(chatAgentId).catch(() => []),
    ]);
    const concurrent = this.chats.get(chatAgentId);
    if (concurrent) return concurrent;
    const chat = new TeamAgentChat(row, agent?.name ?? row.agentId);
    chat.conversation = eventsToConversation(events);
    chat.attachedFiles = attached;
    chat.applyContextState(readContextState(events));
    return this.attach(chat);
  }

  /** Label for prompts and tool output: the team name, or every team a CEO coordinates. */
  private async teamName(chat: TeamAgentChat): Promise<string> {
    const row = await getTeamChat(chat.chatId);
    if (row) {
      const team = await getTeam(row.teamId);
      return team?.name ?? "team";
    }
    const ceoChat = await getCeoChat(chat.chatId);
    const ceo = ceoChat ? await getCeo(ceoChat.ceoId) : null;
    if (!ceo) return "team";
    if (chat.role === "ceo") {
      const names = ceo.teams.map((team) => team.name);
      return names.length ? names.join(" + ") : ceo.name;
    }
    // A leader or member speaks for its own team, not for the whole organisation.
    const roster = await this.roster(chat.chatId);
    return roster.find((entry) => entry.chatAgentId === chat.id)?.teamName ?? ceo.name;
  }

  /** Resolve the agent definition behind a conversation, from a team or from the CEO record. */
  private async resolveAgent(
    row: Pick<TeamAgentChatRecord, "chatId" | "agentId">,
  ): Promise<ResolvedAgent | null> {
    const teamChat = await getTeamChat(row.chatId);
    if (teamChat) {
      const team = await getTeam(teamChat.teamId);
      const agent = team?.agents.find((entry) => entry.id === row.agentId);
      return agent ? { id: agent.id, name: agent.name, systemPrompt: agent.systemPrompt, role: agent.role } : null;
    }

    const ceoChat = await getCeoChat(row.chatId);
    if (!ceoChat) return null;
    const ceo = await getCeo(ceoChat.ceoId);
    if (!ceo) return null;
    if (ceo.id === row.agentId) {
      return { id: ceo.id, name: ceo.name, systemPrompt: ceo.systemPrompt, role: "ceo" };
    }
    for (const team of ceo.teams) {
      const agent = team.agents.find((entry) => entry.id === row.agentId);
      if (agent) return { id: agent.id, name: agent.name, systemPrompt: agent.systemPrompt, role: agent.role };
    }
    return null;
  }

  private attach(chat: TeamAgentChat): TeamAgentChat {
    chat.setFlushHook(() => void this.flushChat(chat).catch(() => {}));
    chat.setStatusHook((status) => {
      publish({ type: "team_chat", sessionId: chat.chatId, agentId: chat.agentId, status });
      void this.syncSessionStatus(chat.chatId);
    });
    this.chats.set(chat.id, chat);
    return chat;
  }

  async snapshot(chatId: string, agentId: string) {
    const row = await findTeamAgentChat(chatId, agentId);
    if (!row) return null;
    const chat = await this.getOrLoad(row.id);
    if (!chat) return null;
    chat.attachedFiles = await listAttachedFiles(chat.id).catch(() => []);
    const persisted = await db.all<{ seq: number; type: string; data: string; ts: number }>(
      "SELECT seq, type, data, ts FROM team_agent_events WHERE chat_agent_id = ? ORDER BY seq ASC LIMIT ?",
      [chat.id, EVENT_LIMIT],
    );
    const messages: MessageView[] = materialize(withPendingTail(persisted, chat.pending));
    return { session: chat.snapshot(), messages, lastSeq: chat.seq, persistedSeq: chat.persistedSeq };
  }

  // ---- runs --------------------------------------------------------------

  private async resolveOptions(
    chat: TeamAgentChat,
    agent: ResolvedAgent,
    teamName: string,
  ): Promise<AgentOptions> {
    const providerId = chat.providerId ?? (await repo.getSetting("default_provider"));
    const modelId = chat.modelId ?? (await repo.getSetting("default_model"));
    if (!providerId || !modelId) {
      throw new Error("No model configured. Open Settings → Models, choose a provider and model, then try again.");
    }
    const provider = await resolveProvider(providerId);
    const models: ModelInfo[] = await getModels(providerId);
    let model = models.find((entry) => entry.id === modelId);
    if (!model) model = { id: modelId, name: modelId, contextWindow: chat.contextWindow, vision: null };
    const missing = [
      model.contextWindow == null ? "context limit" : null,
      model.maxOutput == null ? "output limit" : null,
      model.vision == null ? "vision support" : null,
    ].filter(Boolean);
    if (missing.length) {
      throw new Error(
        `Model “${modelId}” is missing required metadata (${missing.join(", ")}). Open Settings → Models and fill it in before using this model.`,
      );
    }
    if (model.contextWindow && model.contextWindow !== chat.contextWindow) {
      chat.contextWindow = model.contextWindow;
    }
    const reasoningSetting = (await repo.getSetting("reasoning_effort")) ?? "default";
    const reasoningAllowed = provider.isCustom ? Boolean(provider.reasoningEnabled) : true;
    const providerEffort = provider.reasoningEffort?.trim();
    const reasoningEffort = reasoningAllowed
      ? providerEffort && providerEffort !== "default"
        ? providerEffort
        : reasoningSetting
      : null;
    const tempRaw = await repo.getSetting("temperature");
    const temperature = tempRaw !== null && tempRaw !== "" ? Number(tempRaw) : null;
    return {
      provider,
      model,
      systemPrompt: agent.systemPrompt,
      allowedTools: null,
      reasoningEffort,
      temperature: Number.isFinite(temperature as number) ? temperature : null,
      maxTokens: model.maxOutput ?? null,
      memory: false,
      autoTitle: false,
      speech: false,
      parentKind: "team",
      team: this.toolRuntime(chat, teamName),
    };
  }

  private toolRuntime(chat: TeamAgentChat, teamName: string): TeamToolRuntime {
    return {
      chatId: chat.chatId,
      agentId: chat.agentId,
      agentName: chat.title,
      role: chat.role,
      teamName,
      // Scoped to the caller: a CEO reaches the team leaders, a leader reaches its own members.
      roster: () => this.roster(chat.chatId, chat.agentId),
      statuses: async (agentIds) => {
        const roster = await this.roster(chat.chatId, chat.agentId);
        return roster.filter((agent) => agentIds.includes(agent.agentId));
      },
      deliver: (messages) => this.deliver(chat, messages),
    };
  }

  /**
   * Start a user turn for one agent. A message that arrives while the agent is already running is
   * appended as a notification with the next tool results — there is no queue.
   */
  async start(chatId: string, agentId: string, text: string, attachments: Attachment[] = []) {
    const row = await findTeamAgentChat(chatId, agentId);
    if (!row) throw new Error("This agent is not part of the team chat.");
    const chat = await this.getOrLoad(row.id);
    if (!chat) throw new Error("This agent is not part of the team chat.");

    if (this.isRunning(chat.id)) {
      chat.notify({ fromAgentId: "user", fromName: "You", text });
      publish({ type: "team_chat", sessionId: chatId, agentId, status: "running" });
      return { delivered: "notified" as const };
    }

    await this.nameChatFromLeader(chatId, row, text);
    chat.queueMessage(text, attachments, false, false);
    this.launch(chat);
    return { delivered: "started" as const };
  }

  /** Deliver agent-to-agent messages. Returns one row per recipient for the tool result. */
  async deliver(
    from: TeamAgentChat,
    messages: { agent_id: string; message: string }[],
  ): Promise<TeamDelivery[]> {
    const roster = await this.roster(from.chatId, from.agentId);
    const byAgentId = new Map(roster.map((agent) => [agent.agentId, agent]));
    const results: TeamDelivery[] = [];

    for (const message of messages) {
      const target = byAgentId.get(message.agent_id);
      if (!target) throw new Error(`Unknown team member id: ${message.agent_id}`);
      if (target.agentId === from.agentId) throw new Error("An agent cannot delegate to itself.");
      if (!target.chatAgentId) throw new Error(`Team member ${target.name} has no conversation in this chat.`);
      const targetChat = await this.getOrLoad(target.chatAgentId);
      if (!targetChat) throw new Error(`Team member ${target.name} has no conversation in this chat.`);

      const direction = delegationDirection(from.role, target.role);
      if (direction === "down") {
        targetChat.pendingReportTo = from.id;
        targetChat.pendingTask = message.message;
        targetChat.reportedSinceDelegate = false;
        await updateTeamAgentChat(targetChat.id, {
          pendingReportTo: from.id,
          pendingTask: message.message,
        }).catch(() => {});
      }
      if (direction === "up") {
        from.pendingReportTo = null;
        from.pendingTask = null;
        from.reportedSinceDelegate = true;
        await updateTeamAgentChat(from.id, { pendingReportTo: null, pendingTask: null }).catch(() => {});
      }

      const meta = { fromAgentId: from.agentId, fromName: from.title };
      if (this.isRunning(targetChat.id)) {
        targetChat.notify({ ...meta, text: message.message });
        results.push({ agentId: target.agentId, name: target.name, status: "running", delivered: "notified" });
      } else {
        targetChat.queueMessage(message.message, [], false, false, meta);
        this.launch(targetChat);
        results.push({ agentId: target.agentId, name: target.name, status: "idle", delivered: "started" });
      }
    }
    return results;
  }

  private launch(chat: TeamAgentChat) {
    if (this.isRunning(chat.id)) return;
    const promise = this.execute(chat).finally(() => {
      this.runs.delete(chat.id);
      void this.syncSessionStatus(chat.chatId);
      this.scheduleReportSweep(chat.chatId);
    });
    this.runs.set(chat.id, { promise });
    promise.catch((err) => log.error(`team agent ${chat.id} crashed: ${(err as Error).message}`));
  }

  private async execute(chat: TeamAgentChat): Promise<void> {
    try {
      const agent = await this.resolveAgent(chat);
      if (!agent) throw new Error("This agent was removed from the team.");
      const teamName = await this.teamName(chat);
      while (true) {
        const opts = await this.resolveOptions(chat, agent, teamName);
        await new Agent(chat, opts).run();

        // Messages that arrived during the final stream are delivered as their own turn.
        const pending = chat.takeNotifications();
        if (pending.length) {
          const next = pending[0];
          for (const extra of pending.slice(1)) chat.notify(extra);
          chat.queueMessage(next.text, [], false, false, {
            fromAgentId: next.fromAgentId,
            fromName: next.fromName,
          });
          continue;
        }

        if (await this.remindReport(chat)) continue;
        break;
      }
    } catch (err) {
      const message = (err as Error)?.message ?? String(err);
      const aborted = (err as Error)?.name === "AbortError" || chat.controller.signal.aborted;
      // A turn that never reached the model (missing key, no model) still has to show what was
      // asked, otherwise the message silently disappears from the transcript.
      for (let next = chat.takeQueued(); next; next = chat.takeQueued()) {
        chat.pushUserMessage(next.text, next.attachments, "", next.meta);
      }
      chat.error = aborted ? null : message;
      if (!aborted) chat.emit({ type: "error", message });
      chat.setStatus(aborted ? "aborted" : "error");
    } finally {
      chat.running = false;
      chat.flushDeltas();
      killSessionShells(chat.id);
      await this.flushChat(chat, true).catch((err) =>
        log.error(`flush failed for ${chat.id}: ${(err as Error).message}`),
      );
    }
  }

  /**
   * Once an agent finishes a delegated task without reporting, nudge it one time. This covers a
   * member that never answered its leader and a leader that never answered the CEO.
   */
  private async remindReport(chat: TeamAgentChat): Promise<boolean> {
    if (chat.role === "ceo") return false;
    if (
      !shouldRemindReport({
        pendingReportTo: chat.pendingReportTo,
        reportedSinceDelegate: chat.reportedSinceDelegate,
        status: chat.status as TeamAgentStatus,
      })
    ) {
      return false;
    }
    // While a subordinate is still working its report will restart this agent anyway.
    if (await this.hasRunningSubordinate(chat)) return false;
    const roster = await this.roster(chat.chatId);
    const delegator = roster.find((entry) => entry.chatAgentId === chat.pendingReportTo);
    const task = chat.pendingTask;
    chat.pendingReportTo = null;
    chat.pendingTask = null;
    chat.reportedSinceDelegate = false;
    await updateTeamAgentChat(chat.id, { pendingReportTo: null, pendingTask: null }).catch(() => {});
    chat.queueMessage(
      reportReminder(
        delegator?.name ?? "the team leader",
        task,
        delegator?.role === "ceo" ? "the CEO" : "the team leader",
      ),
      [],
      false,
      false,
    );
    return true;
  }

  /**
   * A leader can end its turn while a member is still running, which postpones its report
   * reminder. Whenever a run in a chat finishes, re-check the whole group once everything has
   * settled so a delegator that owes a report is nudged instead of being stranded.
   */
  private scheduleReportSweep(chatId: string): void {
    const existing = this.reportSweeps.get(chatId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.reportSweeps.delete(chatId);
      void this.sweepReports(chatId).catch((err) =>
        log.error(`report sweep failed for ${chatId}: ${(err as Error).message}`),
      );
    }, 1200);
    timer.unref?.();
    this.reportSweeps.set(chatId, timer);
  }

  private async sweepReports(chatId: string): Promise<void> {
    const rows = await listTeamAgentChats(chatId);
    for (const row of rows) {
      if (!row.pendingReportTo || this.isRunning(row.id)) continue;
      const live = await this.getOrLoad(row.id);
      if (!live || live.reportedSinceDelegate) continue;
      if (await this.remindReport(live)) return;
    }
  }

  /** True when someone this agent delegated to is still running. */
  private async hasRunningSubordinate(chat: TeamAgentChat): Promise<boolean> {
    if (chat.role === "member") return false;
    const roster = await this.roster(chat.chatId);
    const self = roster.find((entry) => entry.chatAgentId === chat.id);
    return roster.some((entry) => {
      if (!entry.chatAgentId || entry.chatAgentId === chat.id || !this.isRunning(entry.chatAgentId)) return false;
      if (chat.role === "ceo") return entry.role === "leader";
      return entry.role === "member" && entry.teamId === self?.teamId;
    });
  }

  private async nameChatFromLeader(chatId: string, agent: TeamAgentChatRecord, text: string) {
    if (agent.role !== "leader" && agent.role !== "ceo") return;
    const row = await repo.getSession(chatId);
    if (!row || row.title !== "New chat") return;
    const title = text.replace(/\s+/g, " ").trim().slice(0, 70) || "New chat";
    await repo.updateSession(chatId, { title });
    publish({ type: "title", sessionId: chatId, title });
    void this.broadcastList();
  }

  /** Model or workspace change: apply it to every live agent conversation of the chat. */
  async applySettings(
    chatId: string,
    patch: { workspace?: string; providerId?: string; modelId?: string; contextWindow?: number | null },
  ): Promise<TeamChatView | null> {
    const rows = await listTeamAgentChats(chatId);
    if (!rows.length) return null;
    for (const row of rows) {
      const chat = await this.getOrLoad(row.id);
      if (!chat) continue;
      if (patch.workspace !== undefined) chat.workspace = patch.workspace;
      if (patch.providerId !== undefined) chat.providerId = patch.providerId;
      if (patch.modelId !== undefined) chat.modelId = patch.modelId;
      if (patch.contextWindow !== undefined) chat.contextWindow = patch.contextWindow;
    }
    await updateTeamAgentChats(chatId, patch);
    const sessionPatch: Record<string, unknown> = {};
    if (patch.workspace !== undefined) sessionPatch.workspace = patch.workspace;
    if (patch.providerId !== undefined) sessionPatch.provider_id = patch.providerId;
    if (patch.modelId !== undefined) sessionPatch.model_id = patch.modelId;
    if (patch.contextWindow !== undefined) sessionPatch.context_window = patch.contextWindow;
    if (Object.keys(sessionPatch).length) {
      await repo
        .updateSession(chatId, sessionPatch as Parameters<typeof repo.updateSession>[1])
        .catch(() => {});
    }
    return this.getChat(chatId);
  }

  async abort(chatId: string, agentId: string): Promise<boolean> {
    const row = await findTeamAgentChat(chatId, agentId);
    if (!row) return false;
    const chat = await this.getOrLoad(row.id);
    if (!chat) return false;
    chat.abort();
    chat.setStatus("aborted");
    await this.flushChat(chat, true).catch(() => {});
    publish({ type: "team_chat", sessionId: chatId, agentId, status: "aborted" });
    return true;
  }

  async clear(chatId: string, agentId: string): Promise<boolean> {
    const row = await findTeamAgentChat(chatId, agentId);
    if (!row) return false;
    const chat = await this.getOrLoad(row.id);
    if (!chat) return false;
    chat.abort();
    // Set the status before dropping the log so the resulting event is discarded with it.
    chat.setStatus("idle");
    chat.pending = [];
    chat.seq = 0;
    chat.persistedSeq = 0;
    chat.conversation = [];
    chat.usage = { prompt: 0, completion: 0, total: 0 };
    chat.contextTokens = 0;
    chat.contextBeforeTokens = 0;
    chat.contextBusy = false;
    chat.contextAction = null;
    chat.contextLast = null;
    chat.error = null;
    chat.notifications = [];
    await clearTeamAgentEvents(chat.id);
    return true;
  }

  // ---- persistence -------------------------------------------------------

  async flushChat(chat: TeamAgentChat, force = false) {
    chat.flushDeltas();
    const statusChanged = this.lastPersistedStatus.get(chat.id) !== chat.status;
    if (!chat.pending.length && !statusChanged && !force) return;
    const pendingRows = chat.pending.slice();
    const rows = mergeRows(pendingRows);
    const flushed = new Set(pendingRows);
    const lastSeq = pendingRows.length ? pendingRows[pendingRows.length - 1].seq : chat.persistedSeq;
    try {
      await db.flushTeamAgent(chat.id, rows, lastSeq, {
        status: chat.status,
        tokens: { ...chat.usage, context: chat.contextTokens },
        context: chat.contextTokens,
        error: chat.error,
        pendingReportTo: chat.pendingReportTo,
        pendingTask: chat.pendingTask,
      });
      chat.pending = chat.pending.filter((row) => !flushed.has(row));
      chat.persistedSeq = Math.max(chat.persistedSeq, lastSeq);
      this.lastPersistedStatus.set(chat.id, chat.status);
    } catch (err) {
      log.error(`flush failed for ${chat.id}: ${(err as Error).message}`);
      throw err;
    }
  }

  async flushAll() {
    await Promise.all([...this.chats.values()].map((chat) => this.flushChat(chat).catch(() => {})));
  }

  private async syncSessionStatus(chatId: string) {
    const chats = await listTeamAgentChats(chatId).catch(() => []);
    const running = chats.some((chat) => this.isRunning(chat.id) || chat.status === "running");
    await repo.updateSession(chatId, { status: running ? "running" : "idle" }).catch(() => {});
    publish({ type: "session_status", sessionId: chatId, status: running ? "running" : "idle" });
  }

  async broadcastList() {
    // Imported lazily so the session manager and this module never import each other eagerly.
    const { manager } = await import("../session/manager.ts");
    await manager.broadcastList().catch(() => {});
  }

  async dispose(chatId: string) {
    const rows = await listTeamAgentChats(chatId).catch(() => []);
    for (const row of rows) {
      const chat = this.chats.get(row.id);
      if (!chat) continue;
      chat.abort();
      await this.flushChat(chat, true).catch(() => {});
      killSessionShells(chat.id);
      this.chats.delete(chat.id);
    }
  }

  async shutdown() {
    if (this.flushTimer) clearInterval(this.flushTimer);
    for (const timer of this.reportSweeps.values()) clearTimeout(timer);
    this.reportSweeps.clear();
    await this.flushAll();
    for (const chat of this.chats.values()) killSessionShells(chat.id);
  }
}

export const teamChatManager = new TeamChatManager();
