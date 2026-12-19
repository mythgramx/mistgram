import { EventEmitter } from "node:events";

export interface SessionSummary {
  id: string;
  title: string;
  workspace: string;
  status: string;
  providerId: string | null;
  modelId: string | null;
  customAgent: string | null;
  /** Set when this chat is a multi-agent team chat. */
  teamId?: string | null;
  /** Set when an automation started this chat. */
  scheduleId?: string | null;
  /** Set when a messaging channel started this chat. */
  channelId?: string | null;
  createdAt: number;
  updatedAt: number;
  totalTokens: number;
  contextWindow: number | null;
  archived: boolean;
}

export interface GlobalEvent {
  type:
    | "sessions"
    | "session_status"
    | "title"
    | "session_created"
    | "session_deleted"
    | "assets"
    | "subagent_run"
    | "acp_run"
    | "context_run"
    | "memory_run"
    | "team_chat"
    | "mcp"
    | "schedule"
    | "schedule_run"
    | "voice"
    | "channel";
  sessionId?: string;
  status?: string;
  title?: string;
  sessions?: SessionSummary[];
  asset?: "artifacts" | "slides" | "designs";
  id?: string;
  runId?: string;
  subAgent?: string;
  /** External ACP agent name for `acp_run` events. */
  agent?: string;
  method?: string;
  /** Multi-agent chat events: the agent whose status changed. */
  agentId?: string;
}

/** Process-wide bus feeding the global WebSocket so the sidebar stays live. */
export const globalBus = new EventEmitter();
globalBus.setMaxListeners(1000);

export function publish(event: GlobalEvent) {
  globalBus.emit("event", event);
}
