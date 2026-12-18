import type { AttachedFileRecord } from "../attachments/index.ts";

export type SessionStatus = "idle" | "running" | "waiting" | "error" | "interrupted" | "aborted";

export type UserInputKind = "form" | "questions" | "plan";
export type UserInputStatus = "pending" | "submitted" | "rejected" | "skipped" | "timeout" | "cancelled";

export interface UserInputItem {
  request: string;
  placeholder: string;
}

export interface UserInputQuestion {
  question: string;
  context: string;
  options: string[];
}

export interface UserInputValue {
  index: number;
  request: string;
  value: string;
  rejected?: boolean;
}

export interface UserInputAnswer {
  index: number;
  question: string;
  answer: string;
  skipped?: boolean;
}

export interface UserInputState {
  requestId: string;
  toolCallId: string;
  kind: UserInputKind;
  status: UserInputStatus;
  createdAt: number;
  items?: UserInputItem[];
  questions?: UserInputQuestion[];
  /** Plan text for a plan-review request. */
  plan?: string;
  values?: UserInputValue[];
  answers?: UserInputAnswer[];
}

export interface Attachment {
  id: string;
  name: string;
  path: string;
  size: number;
  mime?: string | null;
  isDirectory?: boolean;
}

export interface QueuedPrompt {
  id: string;
  text: string;
  attachments: Attachment[];
  createdAt: number;
}

export type ContextAction = "compaction" | "sliding";

/** The last completed context-management pass, kept so a reload can explain a sudden drop. */
export interface ContextLast {
  action: ContextAction;
  beforeTokens: number;
  afterTokens: number;
  /** Window in effect for the pass, so later model switches do not rewrite its percentages. */
  window?: number;
  at: number;
  runId?: string;
}

export interface ContextState {
  tokens: number;
  beforeTokens: number;
  contextWindow: number | null;
  busy: boolean;
  action: ContextAction | null;
  last: ContextLast | null;
}

export type AgentEvent =
  | { type: "status"; status: SessionStatus }
  | { type: "memory_context"; messageId: string; text: string }
  | { type: "user_message"; messageId: string; text: string; attachments?: Attachment[] }
  | {
      /** A message another agent of the same multi-agent team sent into this conversation. */
      type: "team_message";
      messageId: string;
      fromAgentId: string;
      fromName: string;
      text: string;
    }
  | { type: "message_start"; messageId: string; role: "assistant" }
  | { type: "text_delta"; messageId: string; text: string }
  | { type: "reasoning_delta"; messageId: string; text: string }
  | { type: "tool_call"; messageId: string; toolCallId: string; name: string; args: string }
  | { type: "tool_progress"; toolCallId: string; stream: "stdout" | "stderr"; chunk: string }
  | { type: "tool_result"; toolCallId: string; name: string; output: string; isError: boolean; durationMs: number }
  | { type: "subagent_run"; toolCallId: string; runId: string; agent: string }
  | {
      type: "acp_run";
      toolCallId: string;
      runId: string;
      agent: string;
      /** Agent logo and site, so the chat card can show the real mark after a refresh. */
      logoUrl?: string | null;
      website?: string | null;
    }
  | { type: "attached_files"; toolCallId: string; files: AttachedFileRecord[] }
  | {
      type: "user_input_request";
      requestId: string;
      toolCallId: string;
      kind: UserInputKind;
      createdAt: number;
      items?: UserInputItem[];
      questions?: UserInputQuestion[];
      /** Plan text for a plan-review request. */
      plan?: string;
    }
  | {
      type: "user_input_response";
      requestId: string;
      toolCallId: string;
      status: Exclude<UserInputStatus, "pending">;
      values?: UserInputValue[];
      answers?: UserInputAnswer[];
    }
  | { type: "message_end"; messageId: string; finishReason?: string | null }
  | { type: "retry"; userMessageId: string }
  | { type: "queue"; items: QueuedPrompt[] }
  | { type: "cleared"; all: boolean; turnIds?: string[] }
  | {
      type: "usage";
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      cachedTokens?: number;
      contextWindow?: number | null;
      /** Estimated tokens in the request that produced this usage. */
      contextTokens?: number;
    }
  | {
      type: "context_usage";
      tokens: number;
      contextWindow: number | null;
      method: "off" | "sliding" | "compaction";
      threshold: number | null;
      /** Request size before this model call's context management, when known. */
      beforeTokens?: number;
      afterTokens?: number;
      /** What management did for this request. */
      action?: "none" | "compaction" | "sliding";
      busy?: boolean;
      runId?: string;
      last?: ContextLast | null;
    }
  | {
      type: "context";
      action: "compacting" | "compacted" | "sliding";
      method: "sliding" | "compaction";
      runId?: string;
      beforeTokens: number;
      afterTokens: number;
      removedMessages: number;
      threshold: number;
      contextWindow?: number | null;
    }
  | {
      type: "context_compacted";
      summary: string;
      summaryMessage: string;
      removedCount: number;
      removeStart?: number;
      /** Index of the latest user prompt inside the removed block, if it must be re-inserted. */
      keptLatestUserIndex?: number | null;
      runId: string;
      beforeTokens: number;
      afterTokens: number;
      threshold: number;
      contextWindow?: number | null;
    }
  | {
      type: "context_sliding";
      removedCount: number;
      removeStart?: number;
      beforeTokens: number;
      afterTokens: number;
      threshold: number;
      contextWindow?: number | null;
    }
  | {
      type: "connector_connect";
      toolCallId: string;
      connector: { slug: string; name: string; logo?: string | null; appUrl?: string | null };
      url?: string | null;
      status: "pending" | "connected" | "failed" | "timeout" | "needs_auth";
      connectedAccountId?: string | null;
      message?: string;
    }
  | {
      type: "mcp_connect";
      toolCallId: string;
      server: { id: string; name: string; kind: "remote" | "local"; logo?: string | null; url?: string | null };
      url?: string | null;
      status: "pending" | "connected" | "failed" | "timeout" | "needs_auth";
      message?: string;
    }
  | {
      /**
       * A generated audio clip. `mode: "tool"` comes from `generate_speech`, `mode: "reply"` from the
       * automatic narration of a finished answer; both render as a player at the end of the turn.
       */
      type: "speech";
      id: string;
      mode: "tool" | "reply";
      url: string;
      /** File written for the user (tool calls only). */
      path: string | null;
      text: string;
      voice: string;
      durationMs: number;
      sizeBytes: number;
      autoPlay?: boolean;
      toolCallId?: string;
    }
  | { type: "error"; message: string }
  | { type: "title"; title: string };

export interface StoredEvent {
  seq: number;
  type: string;
  data: string;
  ts: number;
}

/**
 * Persisted rows plus the unflushed RAM tail. A flush keeps the tail in RAM until the write
 * commits, so a row can appear in both lists for a few milliseconds; keep only rows the
 * database read did not return yet, otherwise the same delta is rendered twice.
 */
export function withPendingTail(persisted: StoredEvent[], pending: StoredEvent[]): StoredEvent[] {
  if (!pending.length) return persisted;
  const lastPersisted = persisted.length ? persisted[persisted.length - 1].seq : 0;
  if (pending[0].seq > lastPersisted) return [...persisted, ...pending];
  return [...persisted, ...pending.filter((row) => row.seq > lastPersisted)];
}

export interface ConnectorConnectState {
  slug: string;
  name: string;
  logo?: string | null;
  appUrl?: string | null;
  url?: string | null;
  status: "pending" | "connected" | "failed" | "timeout" | "needs_auth";
  connectedAccountId?: string | null;
  message?: string;
}

export interface McpConnectState {
  id: string;
  name: string;
  kind: "remote" | "local";
  logo?: string | null;
  url?: string | null;
  status: "pending" | "connected" | "failed" | "timeout" | "needs_auth";
  message?: string;
}

export interface ToolCallView {
  id: string;
  name: string;
  args: string;
  status: "running" | "done" | "error";
  output?: string;
  durationMs?: number;
  subAgentRunId?: string;
  subAgentName?: string;
  acpRunId?: string;
  acpAgentName?: string;
  acpAgentLogo?: string | null;
  attachedFiles?: AttachedFileRecord[];
  userInput?: UserInputState;
  connector?: ConnectorConnectState;
  mcp?: McpConnectState;
}

/** One playable clip attached to a turn. */
export interface SpeechClipView {
  id: string;
  mode: "tool" | "reply";
  url: string;
  path: string | null;
  text: string;
  voice: string;
  durationMs: number;
  sizeBytes: number;
  autoPlay?: boolean;
  toolCallId?: string;
}

export interface MessageView {
  id: string;
  role: "user" | "assistant";
  text: string;
  reasoning?: string;
  reasoningStartedAt?: number;
  reasoningEndedAt?: number;
  done: boolean;
  aborted?: boolean;
  createdAt: number;
  endedAt?: number;
  attachments?: Attachment[];
  toolCalls?: ToolCallView[];
  /** Set on a user-role message that another team agent sent. */
  fromAgentId?: string;
  fromName?: string;
  error?: string;
  /** Hidden after a retry; kept in the event log so the transcript stays append-only. */
  superseded?: boolean;
  /** Audio generated during this turn, played and shown after the answer. */
  speech?: SpeechClipView[];
}

/**
 * Rebuild the LLM conversation from persisted events (used after a server restart).
 * Tool results are attached in the order the model produced them.
 */
export function eventsToConversation(events: { seq: number; type: string; data: string; ts: number }[]): import("../providers/types.ts").ChatMessage[] {
  const conversation: import("../providers/types.ts").ChatMessage[] = [];
  let current: import("../providers/types.ts").ChatMessage | null = null;
  /** Memory block emitted before the user message it belongs to. */
  let pendingInjected = "";

  const flushAssistant = () => {
    if (!current) return;
    if (current.content || current.tool_calls?.length) conversation.push(current);
    current = null;
  };

  for (const ev of events) {
    let payload: any;
    try {
      payload = JSON.parse(ev.data);
    } catch {
      continue;
    }
    switch (ev.type) {
      case "memory_context":
        // Memory is part of the first user turn, not a message of its own.
        pendingInjected = String(payload.text ?? "");
        break;
      case "user_message":
        flushAssistant();
        conversation.push({
          role: "user",
          content: `${payload.text ?? ""}${pendingInjected ? `\n\n${pendingInjected}` : ""}`,
        });
        pendingInjected = "";
        break;
      case "team_message":
        flushAssistant();
        conversation.push({
          role: "user",
          content: `[Message from ${payload.fromName ?? "teammate"}]\n${payload.text ?? ""}`,
        });
        pendingInjected = "";
        break;
      case "retry":
        flushAssistant();
        pendingInjected = "";
        while (conversation.length && conversation[conversation.length - 1].role !== "user") conversation.pop();
        break;
      case "message_start":
        flushAssistant();
        current = { role: "assistant", content: "", tool_calls: [] };
        break;
      case "text_delta":
        if (current) current.content = `${current.content ?? ""}${payload.text ?? ""}`;
        break;
      case "tool_call":
        if (current) {
          current.tool_calls = current.tool_calls ?? [];
          current.tool_calls.push({
            id: payload.toolCallId,
            type: "function",
            function: { name: payload.name, arguments: payload.args ?? "{}" },
          });
        }
        break;
      case "tool_result":
        flushAssistant();
        conversation.push({ role: "tool", tool_call_id: payload.toolCallId, content: payload.output ?? "" });
        break;
      case "context_compacted": {
        flushAssistant();
        const start = Number(payload.removeStart ?? 0);
        const removed = Number(payload.removedCount ?? 0);
        const keptIndex = payload.keptLatestUserIndex;
        const kept = typeof keptIndex === "number" ? conversation[keptIndex] : undefined;
        if (removed > 0) conversation.splice(start, removed);
        conversation.unshift({ role: "user", content: payload.summaryMessage ?? payload.summary ?? "" });
        if (kept) conversation.splice(1, 0, kept);
        break;
      }
      case "context_sliding": {
        flushAssistant();
        const start = Number(payload.removeStart ?? 0);
        const removed = Number(payload.removedCount ?? 0);
        if (removed > 0) conversation.splice(start, removed);
        break;
      }
      case "error":
        flushAssistant();
        break;
      default:
        break;
    }
  }
  flushAssistant();
  return conversation;
}

/**
 * Fold the event log into the message list the UI renders. Used by the snapshot endpoint so a
 * refresh paints instantly without replaying thousands of deltas in the browser.
 */
export function materialize(events: { seq: number; type: string; data: string; ts: number }[]): MessageView[] {
  const messages: MessageView[] = [];
  const byId = new Map<string, MessageView>();
  const toolIndex = new Map<string, ToolCallView>();

  const closeReasoning = (msg: MessageView | undefined, ts: number) => {
    if (msg?.reasoningStartedAt != null && msg.reasoningEndedAt == null) msg.reasoningEndedAt = ts;
  };

  const closeMessage = (msg: MessageView | undefined, ts: number) => {
    if (!msg) return;
    closeReasoning(msg, ts);
    msg.done = true;
    msg.endedAt ??= ts;
  };

  for (const ev of events) {
    let payload: any;
    try {
      payload = JSON.parse(ev.data);
    } catch {
      continue;
    }
    switch (ev.type) {
      case "user_message": {
        const msg: MessageView = {
          id: payload.messageId,
          role: "user",
          text: payload.text ?? "",
          done: true,
          createdAt: ev.ts,
          attachments: payload.attachments ?? [],
        };
        messages.push(msg);
        byId.set(msg.id, msg);
        break;
      }
      case "team_message": {
        const msg: MessageView = {
          id: payload.messageId,
          role: "user",
          text: payload.text ?? "",
          done: true,
          createdAt: ev.ts,
          fromAgentId: payload.fromAgentId,
          fromName: payload.fromName,
        };
        messages.push(msg);
        byId.set(msg.id, msg);
        break;
      }
      case "message_start": {
        const msg: MessageView = {
          id: payload.messageId,
          role: "assistant",
          text: "",
          reasoning: "",
          done: false,
          createdAt: ev.ts,
          toolCalls: [],
        };
        messages.push(msg);
        byId.set(msg.id, msg);
        break;
      }
      case "text_delta": {
        const msg = byId.get(payload.messageId);
        if (msg) {
          closeReasoning(msg, ev.ts);
          msg.text += payload.text ?? "";
        }
        break;
      }
      case "reasoning_delta": {
        const msg = byId.get(payload.messageId);
        if (msg) {
          if (msg.reasoningStartedAt == null) msg.reasoningStartedAt = ev.ts;
          msg.reasoning = (msg.reasoning ?? "") + (payload.text ?? "");
        }
        break;
      }
      case "tool_call": {
        const msg = byId.get(payload.messageId);
        closeReasoning(msg, ev.ts);
        const view: ToolCallView = {
          id: payload.toolCallId,
          name: payload.name,
          args: payload.args ?? "",
          status: "running",
        };
        msg?.toolCalls?.push(view);
        toolIndex.set(view.id, view);
        break;
      }
      case "tool_result": {
        const view = toolIndex.get(payload.toolCallId);
        if (view) {
          view.status = payload.isError ? "error" : "done";
          view.output = payload.output ?? "";
          view.durationMs = payload.durationMs ?? 0;
        }
        break;
      }
      case "subagent_run": {
        const view = toolIndex.get(payload.toolCallId);
        if (view) {
          view.subAgentRunId = payload.runId;
          view.subAgentName = payload.agent;
        }
        break;
      }
      case "acp_run": {
        const view = toolIndex.get(payload.toolCallId);
        if (view) {
          view.acpRunId = payload.runId;
          view.acpAgentName = payload.agent;
          view.acpAgentLogo = payload.logoUrl ?? null;
        }
        break;
      }
      case "attached_files": {
        const view = toolIndex.get(payload.toolCallId);
        if (view) view.attachedFiles = payload.files ?? [];
        break;
      }
      case "user_input_request": {
        const view = toolIndex.get(payload.toolCallId);
        if (view) {
          view.userInput = {
            requestId: payload.requestId,
            toolCallId: payload.toolCallId,
            kind: payload.kind,
            status: "pending",
            createdAt: payload.createdAt ?? ev.ts,
            items: payload.items,
            questions: payload.questions,
            plan: payload.plan,
          };
        }
        break;
      }
      case "user_input_response": {
        const view = toolIndex.get(payload.toolCallId);
        if (view?.userInput) {
          view.userInput.status = payload.status;
          view.userInput.values = payload.values;
          view.userInput.answers = payload.answers;
        }
        break;
      }
      case "connector_connect": {
        const view = toolIndex.get(payload.toolCallId);
        if (view) {
          view.connector = {
            slug: payload.connector?.slug ?? "",
            name: payload.connector?.name ?? "",
            logo: payload.connector?.logo ?? null,
            appUrl: payload.connector?.appUrl ?? null,
            url: payload.url ?? view.connector?.url ?? null,
            status: payload.status,
            connectedAccountId: payload.connectedAccountId ?? null,
            message: payload.message,
          };
        }
        break;
      }
      case "mcp_connect": {
        const view = toolIndex.get(payload.toolCallId);
        if (view) {
          view.mcp = {
            id: payload.server?.id ?? "",
            name: payload.server?.name ?? "",
            kind: payload.server?.kind === "local" ? "local" : "remote",
            logo: payload.server?.logo ?? null,
            url: payload.url ?? view.mcp?.url ?? null,
            status: payload.status,
            message: payload.message,
          };
        }
        break;
      }
      case "speech": {
        const clip: SpeechClipView = {
          id: payload.id,
          mode: payload.mode === "reply" ? "reply" : "tool",
          url: payload.url,
          path: payload.path ?? null,
          text: payload.text ?? "",
          voice: payload.voice ?? "",
          durationMs: Number(payload.durationMs ?? 0) || 0,
          sizeBytes: Number(payload.sizeBytes ?? 0) || 0,
          // A replay never starts playback: only a clip that arrives live may auto-play.
          toolCallId: payload.toolCallId,
        };
        const owner = messages[messages.length - 1];
        if (owner?.role === "assistant") owner.speech = [...(owner.speech ?? []), clip];
        else
          messages.push({
            id: `speech_${payload.id}`,
            role: "assistant",
            text: "",
            done: true,
            createdAt: ev.ts,
            endedAt: ev.ts,
            speech: [clip],
          });
        break;
      }
      case "message_end": {
        const msg = byId.get(payload.messageId);
        if (msg) {
          closeMessage(msg, ev.ts);
        }
        break;
      }
      case "retry": {
        for (let i = messages.length - 1; i >= 0; i--) {
          const msg = messages[i];
          if (msg.role === "user") break;
          closeMessage(msg, ev.ts);
          msg.superseded = true;
        }
        break;
      }
      case "status": {
        if (payload.status !== "running") {
          for (const msg of messages) {
            if (msg.role === "assistant") closeMessage(msg, ev.ts);
          }
        }
        break;
      }
      case "error": {
        const last = messages[messages.length - 1];
        if (last?.role === "assistant") {
          closeMessage(last, ev.ts);
          last.error = payload.message;
        } else
          messages.push({
            id: `err_${ev.seq}`,
            role: "assistant",
            text: "",
            done: true,
            createdAt: ev.ts,
            endedAt: ev.ts,
            error: payload.message,
          });
        break;
      }
      default:
        break;
    }
  }
  return messages;
}

/**
 * The memory block recorded for one user message, if the session has memory enabled.
 * Retrying a first turn must re-attach it: the event log keeps it, so the live conversation must too.
 */
export function memoryContextFor(events: { type: string; data: string }[], messageId: string): string {
  let text = "";
  for (const event of events) {
    if (event.type !== "memory_context") continue;
    try {
      const payload = JSON.parse(event.data);
      if (payload.messageId === messageId) text = String(payload.text ?? "");
    } catch {}
  }
  return text;
}

/**
 * Recover the latest context-management state from an event log. A reload must not lose the
 * fact that a compaction just reduced the request, otherwise the dashboard would look like it
 * dropped without a reason.
 */
export function readContextState(events: { seq: number; type: string; data: string; ts: number }[]): ContextState {
  const state: ContextState = {
    tokens: 0,
    beforeTokens: 0,
    contextWindow: null,
    busy: false,
    action: null,
    last: null,
  };

  for (const ev of events) {
    let payload: any;
    try {
      payload = JSON.parse(ev.data);
    } catch {
      continue;
    }

    switch (ev.type) {
      case "context_usage": {
        if (Number.isFinite(Number(payload.tokens))) state.tokens = Number(payload.tokens);
        if (Number.isFinite(Number(payload.beforeTokens))) state.beforeTokens = Number(payload.beforeTokens);
        if (Number.isFinite(Number(payload.contextWindow)) && Number(payload.contextWindow) > 0) {
          state.contextWindow = Number(payload.contextWindow);
        }
        if (payload.busy !== undefined) state.busy = Boolean(payload.busy);
        if (payload.action === "compaction" || payload.action === "sliding") state.action = payload.action;
        else if (payload.action === "none") state.busy = false;
        if (payload.last) state.last = payload.last as ContextLast;
        break;
      }
      case "context": {
        if (Number.isFinite(Number(payload.beforeTokens))) {
          state.beforeTokens = Number(payload.beforeTokens);
          state.tokens = Number(payload.beforeTokens);
        }
        if (payload.method === "compaction" || payload.method === "sliding") state.action = payload.method;
        if (Number.isFinite(Number(payload.contextWindow)) && Number(payload.contextWindow) > 0) {
          state.contextWindow = Number(payload.contextWindow);
        }
        state.busy = payload.action === "compacting" || payload.action === "sliding";
        break;
      }
      case "context_compacted": {
        if (Number.isFinite(Number(payload.afterTokens))) state.tokens = Number(payload.afterTokens);
        if (Number.isFinite(Number(payload.beforeTokens))) state.beforeTokens = Number(payload.beforeTokens);
        if (Number.isFinite(Number(payload.contextWindow)) && Number(payload.contextWindow) > 0) {
          state.contextWindow = Number(payload.contextWindow);
        }
        state.busy = false;
        state.action = "compaction";
        state.last = {
          action: "compaction",
          beforeTokens: Number(payload.beforeTokens ?? state.beforeTokens),
          afterTokens: Number(payload.afterTokens ?? state.tokens),
          window: state.contextWindow ?? undefined,
          at: ev.ts,
          runId: typeof payload.runId === "string" ? payload.runId : undefined,
        };
        break;
      }
      case "context_sliding": {
        if (Number.isFinite(Number(payload.afterTokens))) state.tokens = Number(payload.afterTokens);
        if (Number.isFinite(Number(payload.beforeTokens))) state.beforeTokens = Number(payload.beforeTokens);
        if (Number.isFinite(Number(payload.contextWindow)) && Number(payload.contextWindow) > 0) {
          state.contextWindow = Number(payload.contextWindow);
        }
        state.busy = false;
        state.action = "sliding";
        state.last = {
          action: "sliding",
          beforeTokens: Number(payload.beforeTokens ?? state.beforeTokens),
          afterTokens: Number(payload.afterTokens ?? state.tokens),
          window: state.contextWindow ?? undefined,
          at: ev.ts,
        };
        break;
      }
      case "status":
        if (payload.status !== "running") state.busy = false;
        break;
      default:
        break;
    }
  }

  return state;
}
