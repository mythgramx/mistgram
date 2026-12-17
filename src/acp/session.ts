import { basename } from "node:path";
import type { AgentContext, SessionUpdate, ToolKind } from "@agentclientprotocol/sdk";
import { methods } from "@agentclientprotocol/sdk";
import type { AgentRunSession } from "../agents/agent.ts";
import type { ChatMessage } from "../providers/types.ts";
import type { AgentEvent, Attachment, SessionStatus } from "../session/events.ts";
import type { QueuedMessage } from "../session/session.ts";
import { newId } from "../util/ids.ts";

/** Same coalescing window the app uses, so an editor is not flooded with one message per token. */
const COALESCE_MS = 16;

const READ_TOOLS = new Set(["file_read", "file_list", "read_directory", "read_image", "fetch_text_from_image", "scan_qr_code"]);
const SEARCH_TOOLS = new Set(["grep", "glob", "astgrep"]);
const EDIT_TOOLS = new Set(["file_write", "str_replace", "apply_patch"]);

function toolKind(name: string): ToolKind {
  if (READ_TOOLS.has(name)) return "read";
  if (SEARCH_TOOLS.has(name)) return "search";
  if (EDIT_TOOLS.has(name)) return "edit";
  if (name === "shall_tool") return "execute";
  if (name === "fetch_text_from_image") return "fetch";
  return "other";
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw || "{}");
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const PATH_KEYS = ["path", "file_path", "filePath", "directory", "source", "target"] as const;

function toolTarget(name: string, args: Record<string, unknown>): { title: string; locations?: { path: string }[] } {
  for (const key of PATH_KEYS) {
    const value = args[key];
    if (typeof value === "string" && value.startsWith("/")) {
      return { title: `${name} ${basename(value)}`, locations: [{ path: value }] };
    }
  }
  const command = args.command;
  if (typeof command === "string") return { title: command.length > 80 ? `${command.slice(0, 77)}…` : command };
  const pattern = args.pattern ?? args.query;
  if (typeof pattern === "string") return { title: `${name} ${pattern}` };
  const url = args.url;
  if (typeof url === "string") return { title: `${name} ${url}` };
  return { title: name };
}

/**
 * In-memory session for ACP. It implements the same surface `Agent` needs, so the editor runs the
 * exact ReAct loop, tools and context management the app uses, and forwards every event as a
 * `session/update` notification instead of an SSE event.
 */
export class AcpSession implements AgentRunSession {
  id: string;
  title = "New chat";
  workspace: string;
  conversation: ChatMessage[] = [];
  contextWindow: number | null;
  contextTokens = 0;
  contextBeforeTokens = 0;
  contextBusy = false;
  contextAction: "compaction" | "sliding" | null = null;
  controller = new AbortController();
  running = false;
  /** Serializes prompt turns: ACP clients may send a second prompt before the first resolves. */
  turn: Promise<unknown> = Promise.resolve();

  private queue: QueuedMessage[] = [];
  private currentMessageId: string | null = null;
  private pendingText = new Map<string, string>();
  private pendingReasoning = new Map<string, string>();
  private pendingProgress = new Map<string, string>();
  private flushTimer: NodeJS.Timeout | null = null;

  client: AgentContext;

  constructor(id: string, cwd: string, contextWindow: number | null, client: AgentContext) {
    this.client = client;
    this.id = id;
    this.workspace = cwd;
    this.contextWindow = contextWindow;
  }

  // ---- ACP transport --------------------------------------------------

  private send(update: SessionUpdate) {
    this.client.notify(methods.client.session.update, { sessionId: this.id, update }).catch(() => {
      // The editor closed the connection; nothing left to notify.
    });
  }

  private chunk(kind: "agent_message_chunk" | "agent_thought_chunk", messageId: string | null, text: string) {
    if (!text) return;
    this.send({
      sessionUpdate: kind,
      messageId: messageId ?? undefined,
      content: { type: "text", text },
    });
  }

  private scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushDeltas();
    }, COALESCE_MS);
    this.flushTimer.unref?.();
  }

  flushDeltas() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.pendingText.size) {
      const entries = [...this.pendingText];
      this.pendingText.clear();
      for (const [messageId, text] of entries) this.chunk("agent_message_chunk", messageId, text);
    }
    if (this.pendingReasoning.size) {
      const entries = [...this.pendingReasoning];
      this.pendingReasoning.clear();
      for (const [messageId, text] of entries) this.chunk("agent_thought_chunk", messageId, text);
    }
    if (this.pendingProgress.size) {
      const entries = [...this.pendingProgress];
      this.pendingProgress.clear();
      for (const [toolCallId, text] of entries) {
        this.send({
          sessionUpdate: "tool_call_update",
          toolCallId,
          status: "in_progress",
          content: [{ type: "content", content: { type: "text", text } }],
        });
      }
    }
  }

  // ---- AgentRunSession ------------------------------------------------

  resetAbortController() {
    this.controller = new AbortController();
  }

  abort() {
    this.controller.abort();
    this.clearQueue();
  }

  queueMessage(text: string, attachments: Attachment[] = []): QueuedMessage {
    const item: QueuedMessage = { id: newId("q"), text, attachments, createdAt: Date.now() };
    this.queue.push(item);
    return item;
  }

  takeQueued(): QueuedMessage | undefined {
    return this.queue.shift();
  }

  clearQueue() {
    this.queue = [];
  }

  pushUserMessage(text: string, attachments: Attachment[] = [], injectedContext = ""): string {
    const messageId = newId("msg");
    const note = attachments.length
      ? `\n\n[Attached files for this request — read them with file_read before answering]\n${attachments
          .map((a) => `- ${a.path}${a.isDirectory ? "/ (directory)" : ""} (${a.name})`)
          .join("\n")}`
      : "";
    const memory = injectedContext.trim() ? `\n\n${injectedContext}` : "";
    this.conversation.push({ role: "user", content: text + note + memory });
    return messageId;
  }

  setTitle(title: string) {
    if (this.title === title) return;
    this.title = title;
    this.send({ sessionUpdate: "session_info_update", title });
  }

  setStatus(status: SessionStatus) {
    this.running = status === "running";
  }

  addUsage(usage: { promptTokens: number; completionTokens: number; totalTokens: number }) {
    if (!this.contextWindow) return;
    this.send({
      sessionUpdate: "usage_update",
      used: this.contextTokens || usage.promptTokens,
      size: this.contextWindow,
    });
  }

  delta(kind: "text" | "reasoning", messageId: string, text: string) {
    if (!text) return;
    const map = kind === "text" ? this.pendingText : this.pendingReasoning;
    map.set(messageId, (map.get(messageId) ?? "") + text);
    this.scheduleFlush();
  }

  toolProgress(toolCallId: string, _stream: "stdout" | "stderr", chunk: string) {
    if (!chunk) return;
    this.pendingProgress.set(toolCallId, (this.pendingProgress.get(toolCallId) ?? "") + chunk);
    this.scheduleFlush();
  }

  emit(event: AgentEvent) {
    switch (event.type) {
      case "message_start":
        this.currentMessageId = event.messageId;
        break;
      case "message_end":
        this.flushDeltas();
        this.currentMessageId = null;
        break;
      case "tool_call": {
        this.flushDeltas();
        const args = parseArgs(event.args);
        const { title, locations } = toolTarget(event.name, args);
        this.send({
          sessionUpdate: "tool_call",
          toolCallId: event.toolCallId,
          title,
          name: event.name,
          kind: toolKind(event.name),
          status: "pending",
          rawInput: args,
          ...(locations ? { locations } : {}),
        });
        break;
      }
      case "tool_result": {
        this.flushDeltas();
        this.send({
          sessionUpdate: "tool_call_update",
          toolCallId: event.toolCallId,
          status: event.isError ? "failed" : "completed",
          content: [{ type: "content", content: { type: "text", text: event.output } }],
          rawOutput: event.output,
        });
        break;
      }
      case "error":
        this.flushDeltas();
        this.chunk("agent_message_chunk", this.currentMessageId, `**Error:** ${event.message}`);
        break;
      case "title":
        this.send({ sessionUpdate: "session_info_update", title: event.title });
        break;
      default:
        break;
    }
  }
}
