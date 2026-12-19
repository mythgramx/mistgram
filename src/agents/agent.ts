import { readFile } from "node:fs/promises";
import { platform } from "node:os";
import { executeTool, getTool, killSessionShells, toolSpecs, type ToolExecution } from "../tools/index.ts";
import type { ToolContext } from "../tools/types.ts";
import type { ChatMessage, ModelInfo, ProviderConfig } from "../providers/types.ts";
import type { QueuedMessage } from "../session/session.ts";
import type { AgentEvent, Attachment, SessionStatus } from "../session/events.ts";
import { newId } from "../util/ids.ts";
import { createLogger } from "../util/logger.ts";
import { streamWithDegradation } from "./stream.ts";
import { createSubAgentRuntime } from "../subagents/runtime.ts";
import type { SubAgentRuntime } from "../subagents/types.ts";
import { loadContextSettings, manageContext, type ContextSettings } from "../context/index.ts";
import { cancelSessionUserInputs } from "../interaction/index.ts";
import { buildMemoryContext, loadMemorySettings, type MemorySettings } from "../memory/index.ts";
import { generativeUiSection } from "../generativeui/index.ts";
import { datadir } from "../datadir/index.ts";
import type { TeamToolRuntime } from "../teams/types.ts";
import { teamSection } from "../teams/prompt.ts";
import { CHANNEL_PROMPT_SECTION } from "../channels/prompt.ts";

const log = createLogger("agent");

let systemPromptTemplate: string | null = null;

const MEMORY_PROMPT_BLOCK = /<!-- memory:start -->[\s\S]*?<!-- memory:end -->/;

function renderSystemPrompt(template: string, workspace: string, memoryEnabled: boolean): string {
  const text = memoryEnabled
    ? template
    : template.replace(
        MEMORY_PROMPT_BLOCK,
        "Memory is turned off in Settings → Memory: nothing is injected into requests and `memory_search` is unavailable.",
      );
  return text
    .replaceAll("${workspaceRoot}", workspace)
    .replaceAll("${memoryDir}", datadir.memory)
    .replaceAll("${knowledgeDir}", datadir.knowledge)
    .replaceAll("${platform}", `${platform()}`)
    .replaceAll("${date}", new Date().toISOString().slice(0, 10));
}

async function loadSystemPrompt(): Promise<string> {
  if (!systemPromptTemplate) {
    const url = new URL("./prompt/system-prompt.md", import.meta.url);
    systemPromptTemplate = await readFile(url, "utf8");
  }
  return systemPromptTemplate;
}

export interface AgentOptions {
  provider: ProviderConfig;
  model: ModelInfo;
  customAgent?: string | null;
  systemPrompt?: string | null;
  allowedTools?: string[] | null;
  reasoningEffort?: string | null;
  temperature?: number | null;
  maxTokens?: number | null;
  /** Persistent memory injection and `memory_search`. Team agents turn this off. */
  memory?: boolean;
  /** Name the chat from the first user prompt. Team chats name themselves from the leader. */
  autoTitle?: boolean;
  /** Context-run owner kind, so compaction runs can be grouped per chat type. */
  parentKind?: "chat" | "team";
  /** Present only for a multi-agent team agent; exposes the three team tools. */
  team?: TeamToolRuntime;
  /** Set for a chat owned by a messaging channel: hides in-app tools and the generated-UI prompt. */
  channel?: boolean;
  /**
   * Read each finished answer aloud with the local Piper voice. Team agents turn this off: a
   * member's report is an internal message, not something to speak to the user.
   */
  speech?: boolean;
}

interface AccumulatedToolCall {
  id: string;
  name: string;
  args: string;
}

/**
 * Everything the ReAct loop needs from a session. `AgentSession` is the app implementation;
 * the ACP server supplies its own in-memory session so the same loop drives an editor chat.
 */
export interface AgentRunSession {
  id: string;
  title: string;
  workspace: string;
  conversation: ChatMessage[];
  contextWindow: number | null;
  contextTokens: number;
  contextBeforeTokens: number;
  contextBusy: boolean;
  contextAction: "compaction" | "sliding" | null;
  controller: AbortController;
  running: boolean;
  resetAbortController(): void;
  takeQueued(): QueuedMessage | undefined;
  pushUserMessage(
    text: string,
    attachments?: Attachment[],
    injectedContext?: string,
    meta?: { fromAgentId: string; fromName: string },
  ): string;
  /** Incoming agent-to-agent messages waiting to be appended after the next tool results. */
  takeNotifications?(): { fromAgentId: string; fromName: string; text: string }[];
  setTitle(title: string): void;
  setStatus(status: SessionStatus): void;
  clearQueue(): void;
  emit(event: AgentEvent): void;
  delta(kind: "text" | "reasoning", messageId: string, text: string): void;
  toolProgress(toolCallId: string, stream: "stdout" | "stderr", chunk: string): void;
  flushDeltas(): void;
  addUsage(usage: { promptTokens: number; completionTokens: number; totalTokens: number }): void;
}

/**
 * ReAct agent. Thought → native tool call → observation → repeat, with no iteration cap.
 * Every token is streamed to the session the moment it arrives.
 */
export class Agent {
  private subAgentRuntime: SubAgentRuntime | null = null;
  private contextSettings: ContextSettings | null = null;
  private memorySettings: MemorySettings | null = null;

  constructor(
    private session: AgentRunSession,
    private opts: AgentOptions,
  ) {}

  private runtime(): SubAgentRuntime {
    if (!this.subAgentRuntime) {
      this.subAgentRuntime = createSubAgentRuntime({
        workspace: this.session.workspace,
        sessionId: this.session.id,
        provider: this.opts.provider,
        model: this.opts.model,
        reasoningEffort: this.opts.reasoningEffort ?? null,
        temperature: this.opts.temperature ?? null,
        maxTokens: this.opts.maxTokens ?? null,
        contextWindow: this.session.contextWindow,
        getSignal: () => this.session.controller.signal,
        getConversation: () => this.session.conversation,
        onRunStarted: ({ runId, agent, toolCallId }) => {
          if (toolCallId) this.session.emit({ type: "subagent_run", toolCallId, runId, agent });
        },
      });
    }
    return this.subAgentRuntime;
  }

  async run(): Promise<void> {
    const session = this.session;
    session.running = true;
    session.resetAbortController();
    try {
      while (true) {
        const next = session.takeQueued();
        if (!next) break;
        if (!next.retry) {
          // Memory is appended once, to the first user input of the session, so later turns and
          // queued follow-ups do not repeat it. Team agents never inject memory.
          const isFirstInput = !session.conversation.some((message) => message.role === "user");
          const injected =
            isFirstInput && this.opts.memory !== false ? await buildMemoryContext().catch(() => "") : "";
          session.pushUserMessage(next.text, next.attachments, injected, next.meta);
        }
        if (this.opts.autoTitle !== false && session.title === "New chat") {
          const title = next.text.replace(/\s+/g, " ").trim().slice(0, 70) || "New chat";
          session.setTitle(title);
        }
        await this.react();
      }
      session.setStatus("idle");
    } catch (err) {
      session.clearQueue();
      if ((err as Error)?.name === "AbortError" || session.controller.signal.aborted) {
        session.setStatus("aborted");
      } else {
        log.error(`session ${session.id} failed: ${(err as Error).message}`);
        session.emit({ type: "error", message: (err as Error).message });
        session.setStatus("error");
      }
    } finally {
      session.running = false;
      cancelSessionUserInputs(session.id);
      session.flushDeltas();
      killSessionShells(session.id);
    }
  }

  private async react(): Promise<void> {
    const session = this.session;
    session.setStatus("running");
    this.contextSettings = await loadContextSettings().catch(() => this.contextSettings);
    this.memorySettings = await loadMemorySettings().catch(() => this.memorySettings);
    const memoryEnabled = this.opts.memory !== false && (this.memorySettings?.enabled ?? true);
    const base = this.opts.systemPrompt
      ? renderSystemPrompt(this.opts.systemPrompt, session.workspace, memoryEnabled)
      : renderSystemPrompt(await loadSystemPrompt(), session.workspace, memoryEnabled);
    // Generative UI is a capability, not a persona: appended last so a custom agent's prompt
    // still leads, and dropped entirely when the setting is off.
    // A channel has no renderer, so the generated-UI prompt would only invite unusable answers.
    const uiSection = this.opts.channel ? null : await generativeUiSection().catch(() => null);
    const team = this.opts.team ? await teamSection(this.opts.team).catch(() => null) : null;
    const channelSection = this.opts.channel ? CHANNEL_PROMPT_SECTION : null;
    const system = [base, team, channelSection, uiSection].filter(Boolean).join("\n\n");
    if (!session.contextWindow && this.opts.model.contextWindow) {
      session.contextWindow = this.opts.model.contextWindow;
    }
    const contextMethod = this.contextSettings?.method ?? "off";
    const contextThreshold =
      contextMethod === "compaction"
        ? (this.contextSettings?.compactThreshold ?? null)
        : contextMethod === "sliding"
          ? (this.contextSettings?.slidingThreshold ?? null)
          : null;

    /** Set when the model called `generate_speech` itself, so the answer is not narrated twice. */
    let spokeWithTool = false;
    const speechReady = this.opts.speech === false ? false : await this.voiceReady();

    while (true) {
      if (session.controller.signal.aborted) throw new DOMException("Aborted", "AbortError");

      // Recomputed each iteration so connectors connected mid-turn become available immediately.
      const tools = toolSpecs(
        { vision: this.opts.model.vision },
        this.opts.allowedTools ?? undefined,
        undefined,
        undefined,
        { memory: memoryEnabled, team: Boolean(this.opts.team), speech: speechReady, channel: Boolean(this.opts.channel) },
      );
      const toolsTokens = Math.ceil(JSON.stringify(tools).length / 4);

      const managed = await manageContext({
        sessionId: session.id,
        parentKind: this.opts.parentKind ?? "chat",
        parentId: session.id,
        messages: session.conversation,
        system,
        contextWindow: session.contextWindow,
        workspace: session.workspace,
        provider: this.opts.provider,
        model: this.opts.model,
        reasoningEffort: this.opts.reasoningEffort ?? null,
        temperature: this.opts.temperature ?? null,
        maxTokens: this.opts.maxTokens ?? null,
        toolsTokens,
        signal: session.controller.signal,
        emit: (event) => session.emit(event),
        settings: this.contextSettings ?? undefined,
      });
      if (managed.changed) session.conversation = managed.messages;
      session.contextTokens = managed.afterTokens;
      session.contextBeforeTokens = managed.beforeTokens;
      session.contextBusy = false;
      if (managed.changed && managed.method) session.contextAction = managed.method;
      const lastContext = managed.changed && managed.method
        ? {
            action: managed.method,
            beforeTokens: managed.beforeTokens,
            afterTokens: managed.afterTokens,
            window: session.contextWindow ?? undefined,
            at: Date.now(),
            runId: managed.runId,
          }
        : undefined;
      session.emit({
        type: "context_usage",
        tokens: managed.afterTokens,
        contextWindow: session.contextWindow,
        method: contextMethod,
        threshold: contextThreshold,
        beforeTokens: managed.beforeTokens,
        afterTokens: managed.afterTokens,
        action: managed.changed ? managed.method : "none",
        busy: false,
        runId: managed.runId,
        ...(lastContext ? { last: lastContext } : {}),
      });

      const messageId = newId("msg");
      session.emit({ type: "message_start", messageId, role: "assistant" });

      const assistantText: string[] = [];
      const acc = new Map<number, AccumulatedToolCall>();
      let finishReason: string | null = null;

      const messages: ChatMessage[] = [{ role: "system", content: system }, ...session.conversation];
      const stream = streamWithDegradation({
        provider: this.opts.provider,
        model: this.opts.model.id,
        messages,
        tools,
        reasoningEffort: this.opts.reasoningEffort ?? null,
        temperature: this.opts.temperature ?? null,
        maxTokens: this.opts.maxTokens ?? null,
        signal: session.controller.signal,
        label: `${this.opts.provider.id}/${this.opts.model.id}`,
      });

      for await (const chunk of stream) {
        switch (chunk.type) {
          case "text":
            assistantText.push(chunk.text);
            session.delta("text", messageId, chunk.text);
            break;
          case "reasoning":
            session.delta("reasoning", messageId, chunk.text);
            break;
          case "tool_call": {
            const current = acc.get(chunk.index) ?? { id: "", name: "", args: "" };
            if (chunk.id && !current.id) current.id = chunk.id;
            if (chunk.name) {
              if (!current.name) current.name = chunk.name;
              else if (chunk.name !== current.name && chunk.name.startsWith(current.name)) current.name = chunk.name;
            }
            if (chunk.arguments) current.args += chunk.arguments;
            acc.set(chunk.index, current);
            break;
          }
          case "usage": {
            session.addUsage(chunk.usage);
            session.emit({
              type: "usage",
              promptTokens: chunk.usage.promptTokens,
              completionTokens: chunk.usage.completionTokens,
              totalTokens: chunk.usage.totalTokens,
              cachedTokens: chunk.usage.cachedTokens,
              contextWindow: session.contextWindow,
              contextTokens: session.contextTokens,
            });
            break;
          }
          case "finish":
            finishReason = chunk.reason;
            break;
        }
      }

      session.emit({ type: "message_end", messageId, finishReason });
      session.flushDeltas();

      const calls: AccumulatedToolCall[] = [...acc.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, c]) => ({ id: c.id || newId("call"), name: c.name, args: c.args || "{}" }))
        .filter((c) => c.name);

      const assistantMessage: ChatMessage = {
        role: "assistant",
        content: assistantText.join(""),
        ...(calls.length
          ? {
              tool_calls: calls.map((c) => ({
                id: c.id,
                type: "function" as const,
                function: { name: c.name, arguments: c.args || "{}" },
              })),
            }
          : {}),
      };
      if (assistantMessage.content || calls.length) session.conversation.push(assistantMessage);

      if (!calls.length) {
        await this.narrate(assistantText.join(""), spokeWithTool);
        return;
      }

      for (const call of calls) {
        session.emit({ type: "tool_call", messageId, toolCallId: call.id, name: call.name, args: call.args });
      }

      const results = await this.executeCalls(calls);
      if (calls.some((call) => call.name === "generate_speech")) spokeWithTool = true;

      for (let i = 0; i < calls.length; i++) {
        const call = calls[i];
        const res = results[i].result;
        session.emit({
          type: "tool_result",
          toolCallId: call.id,
          name: call.name,
          output: res.output,
          isError: Boolean(res.isError),
          durationMs: results[i].durationMs,
        });
        session.conversation.push({ role: "tool", tool_call_id: call.id, content: res.output });
        if (res.images?.length) {
          session.conversation.push({
            role: "user",
            content: [
              { type: "text", text: `Image returned by ${call.name}:` },
              ...res.images.map((url: string) => ({ type: "image_url" as const, image_url: { url } })),
            ],
          });
        }
      }

      // Teammates that messaged this agent mid-run are delivered once, right after the tool
      // results, so the model sees them on its next call without breaking tool-message ordering.
      const notes = session.takeNotifications?.() ?? [];
      for (const note of notes) {
        session.conversation.push({ role: "user", content: `[Message from ${note.fromName}]\n${note.text}` });
        session.emit({
          type: "team_message",
          messageId: newId("msg"),
          fromAgentId: note.fromAgentId,
          fromName: note.fromName,
          text: note.text,
        });
      }
    }
  }

  /** Whether Piper is installed, so `generate_speech` is offered only when it can work. */
  private async voiceReady(): Promise<boolean> {
    try {
      const { voiceManager } = await import("../voice/index.ts");
      return await voiceManager.isInstalled();
    } catch {
      return false;
    }
  }

  /**
   * Read the finished answer aloud with the local Piper voice.
   *
   * Best effort by design: a missing voice, a stopped server or an aborted turn must never turn a
   * successful reply into a failed one, so every error is logged and swallowed.
   */
  private async narrate(text: string, spokeWithTool: boolean): Promise<void> {
    if (this.opts.speech === false || spokeWithTool) return;
    if (!text.trim() || this.session.controller.signal.aborted) return;
    try {
      const { voiceManager } = await import("../voice/index.ts");
      await voiceManager.speakReply({
        text,
        emit: (event) => this.session.emit(event),
        signal: this.session.controller.signal,
      });
    } catch (err) {
      log.debug(`reply narration skipped: ${(err as Error).message}`);
    }
  }

  private async executeCalls(calls: AccumulatedToolCall[]): Promise<ToolExecution[]> {
    const session = this.session;
    const ctxFor = (call: AccumulatedToolCall): ToolContext => ({
      workspace: session.workspace,
      sessionId: session.id,
      signal: session.controller.signal,
      model: { vision: this.opts.model.vision, tools: this.opts.model.tools, reasoning: this.opts.model.reasoning, contextWindow: session.contextWindow },
      onProgress: (chunk, stream) => session.toolProgress(call.id, stream, chunk),
      subAgents: this.runtime(),
      toolCallId: call.id,
      emit: (event) => session.emit(event),
      team: this.opts.team,
    });

    const allReadOnly = calls.every((c) => getTool(c.name)?.readOnly);
    if (allReadOnly && calls.length > 1) {
      const { mapLimit } = await import("../util/async.ts");
      return mapLimit(calls, 8, (call) => executeTool(call.name, call.id, call.args, ctxFor(call)));
    }
    const out: ToolExecution[] = [];
    for (const call of calls) {
      if (session.controller.signal.aborted) {
        out.push({ name: call.name, callId: call.id, args: {}, result: { output: "Aborted before execution", isError: true }, durationMs: 0 });
        continue;
      }
      out.push(await executeTool(call.name, call.id, call.args, ctxFor(call)));
    }
    return out;
  }
}
