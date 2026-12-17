import { readFile } from "node:fs/promises";
import { platform } from "node:os";
import { streamWithDegradation } from "../../agents/stream.ts";
import type { ChatMessage, ModelInfo, ProviderConfig } from "../../providers/types.ts";
import { executeTool, getTool, toolSpecs, type ToolExecution } from "../../tools/index.ts";
import type { ToolContext } from "../../tools/types.ts";
import { newId } from "../../util/ids.ts";
import { isInside } from "../../util/store.ts";
import type { MemoryRun, MemoryRunTrigger } from "./run.ts";

/**
 * Common file tools plus memory search. The memory agent reads the project and the memory
 * directory, but every write is confined to the memory directory (see `guardWrite`).
 */
export const MEMORY_AGENT_TOOLS = [
  "file_read",
  "file_write",
  "file_list",
  "read_directory",
  "grep",
  "glob",
  "str_replace",
  "apply_patch",
  "memory_search",
];

const MUTATING_TOOLS = new Set(["file_write", "str_replace", "apply_patch"]);

export interface MemoryAgentInput {
  provider: ProviderConfig;
  model: ModelInfo;
  reasoningEffort?: string | null;
  temperature?: number | null;
  maxTokens?: number | null;
  systemPrompt: string;
  /** The main agent's full conversation, system prompt excluded. Sent verbatim. */
  conversation: ChatMessage[];
  memoryDir: string;
  workspace: string;
  trigger: MemoryRunTrigger;
  intervalMinutes: number;
}

export interface AccumulatedToolCall {
  id: string;
  name: string;
  args: string;
}

let systemPromptTemplate: string | null = null;

async function loadSystemPromptTemplate(): Promise<string> {
  if (!systemPromptTemplate) {
    systemPromptTemplate = await readFile(new URL("./system-prompt.md", import.meta.url), "utf8");
  }
  return systemPromptTemplate;
}

export async function buildMemoryAgentPrompt(workspace: string, memoryDir: string): Promise<string> {
  const template = await loadSystemPromptTemplate();
  return template
    .replaceAll("${memoryDir}", memoryDir)
    .replaceAll("${workspace}", workspace)
    .replaceAll("${date}", new Date().toISOString().slice(0, 10))
    .replaceAll("${platform}", platform());
}

function buildInstruction(input: MemoryAgentInput): string {
  const reason =
    input.trigger === "manual"
      ? "The user asked for a memory pass from the memory dashboard."
      : `The chat has been idle for ${input.intervalMinutes} minute(s) since the last user input.`;
  return [
    "The main agent's full conversation is above. Its system prompt is not included.",
    reason,
    `Messages in this context: ${input.conversation.length}.`,
    `Memory directory: ${input.memoryDir}`,
    "Read the existing memory files, then merge what this conversation established into them.",
    "Do not modify anything outside the memory directory. Finish with a short report of what changed.",
  ].join("\n");
}

/**
 * The timer can fire while the main agent is mid-tool-round. A trailing assistant message whose
 * tool calls have no results yet would make the request invalid, so drop only that unfinished
 * round. Everything the main agent has actually completed is sent verbatim.
 */
function prepareConversation(messages: ChatMessage[]): ChatMessage[] {
  const out = [...messages];
  let end = out.length;
  const trailingTools: ChatMessage[] = [];
  while (end > 0 && out[end - 1].role === "tool") {
    trailingTools.unshift(out[end - 1]);
    end -= 1;
  }
  const assistant = end > 0 ? out[end - 1] : null;
  if (assistant?.role === "assistant" && assistant.tool_calls?.length) {
    const answered = new Set(trailingTools.map((message) => message.tool_call_id));
    const complete = assistant.tool_calls.every((call) => answered.has(call.id));
    if (!complete) return out.slice(0, end - 1);
  }
  return out;
}

/** Every mutating call must target the memory directory. */
export function guardWrite(call: AccumulatedToolCall, memoryDir: string): string | null {
  if (!MUTATING_TOOLS.has(call.name)) return null;
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(call.args || "{}") as Record<string, unknown>;
  } catch {
    return `Invalid JSON arguments for ${call.name}.`;
  }
  const paths: string[] = [];
  if (typeof args.file_path === "string") paths.push(args.file_path);
  if (typeof args.input === "string") {
    for (const line of args.input.split(/\r?\n/)) {
      const match = /^\*\*\* (?:Add File|Update File|Delete File|Move to):\s*(.+)$/.exec(line.trim());
      if (match) paths.push(match[1].trim());
    }
  }
  for (const path of paths) {
    if (!path || !isInside(memoryDir, path)) {
      return `Refused: ${call.name} may only write inside ${memoryDir}. Path: ${path || "(missing)"}`;
    }
  }
  return null;
}

/**
 * Run the memory agent's own ReAct loop. It reads the main agent's context and edits the memory
 * files; the final answer is the report shown in the dashboard.
 */
export async function runMemoryAgent(run: MemoryRun, input: MemoryAgentInput): Promise<string> {
  const allowed = new Set(MEMORY_AGENT_TOOLS);
  const specs = toolSpecs({ vision: input.model.vision }, allowed, undefined, undefined, { memory: true });
  const messages: ChatMessage[] = [
    { role: "system", content: input.systemPrompt },
    ...prepareConversation(input.conversation),
    { role: "user", content: buildInstruction(input) },
  ];

  while (true) {
    if (run.controller.signal.aborted) throw new DOMException("Aborted", "AbortError");

    const messageId = newId("msg");
    run.emit({ type: "message_start", messageId, role: "assistant" });

    const assistantText: string[] = [];
    const acc = new Map<number, AccumulatedToolCall>();
    let finishReason: string | null = null;

    const stream = streamWithDegradation({
      provider: input.provider,
      model: input.model.id,
      messages,
      tools: specs,
      reasoningEffort: input.reasoningEffort ?? null,
      temperature: input.temperature ?? null,
      maxTokens: input.maxTokens ?? null,
      signal: run.controller.signal,
      label: `memory/${input.model.id}`,
    });

    for await (const chunk of stream) {
      switch (chunk.type) {
        case "text":
          assistantText.push(chunk.text);
          run.delta("text", messageId, chunk.text);
          break;
        case "reasoning":
          run.delta("reasoning", messageId, chunk.text);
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
        case "usage":
          run.addUsage(chunk.usage);
          run.emit({
            type: "usage",
            promptTokens: chunk.usage.promptTokens,
            completionTokens: chunk.usage.completionTokens,
            totalTokens: chunk.usage.totalTokens,
            cachedTokens: chunk.usage.cachedTokens,
            contextWindow: run.contextWindow,
          });
          break;
        case "finish":
          finishReason = chunk.reason;
          break;
      }
    }

    run.emit({ type: "message_end", messageId, finishReason });
    run.flushDeltas();

    const calls: AccumulatedToolCall[] = [...acc.entries()]
      .toSorted((a, b) => a[0] - b[0])
      .map(([, call]) => ({ id: call.id || newId("call"), name: call.name, args: call.args || "{}" }))
      .filter((call) => call.name);

    const assistantMessage: ChatMessage = {
      role: "assistant",
      content: assistantText.join(""),
      ...(calls.length
        ? {
            tool_calls: calls.map((call) => ({
              id: call.id,
              type: "function" as const,
              function: { name: call.name, arguments: call.args || "{}" },
            })),
          }
        : {}),
    };
    if (assistantMessage.content || calls.length) messages.push(assistantMessage);

    if (!calls.length) return assistantText.join("").trim();

    for (const call of calls) {
      run.emit({ type: "tool_call", messageId, toolCallId: call.id, name: call.name, args: call.args });
    }

    const results = await executeCalls(run, input, calls, allowed);
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i];
      const res = results[i].result;
      run.emit({
        type: "tool_result",
        toolCallId: call.id,
        name: call.name,
        output: res.output,
        isError: Boolean(res.isError),
        durationMs: results[i].durationMs,
      });
      messages.push({ role: "tool", tool_call_id: call.id, content: res.output });
    }
  }
}

async function executeCalls(
  run: MemoryRun,
  input: MemoryAgentInput,
  calls: AccumulatedToolCall[],
  allowed: Set<string>,
): Promise<ToolExecution[]> {
  const ctxFor = (call: AccumulatedToolCall): ToolContext => ({
    workspace: run.workspace,
    sessionId: run.id,
    signal: run.controller.signal,
    model: {
      vision: input.model.vision,
      tools: input.model.tools,
      reasoning: input.model.reasoning,
      contextWindow: run.contextWindow,
    },
    onProgress: (chunk, stream) => run.toolProgress(call.id, stream, chunk),
    emit: (event) => run.emit(event),
  });

  const out: ToolExecution[] = [];
  const allReadOnly = calls.every((call) => allowed.has(call.name) && getTool(call.name)?.readOnly);
  if (allReadOnly && calls.length > 1) {
    const { mapLimit } = await import("../../util/async.ts");
    return mapLimit(calls, 8, (call) => Promise.resolve(executeGuarded(run, input, call, ctxFor(call), allowed)));
  }

  for (const call of calls) {
    if (run.controller.signal.aborted) {
      out.push({ name: call.name, callId: call.id, args: {}, result: { output: "Aborted before execution", isError: true }, durationMs: 0 });
      continue;
    }
    out.push(await executeGuarded(run, input, call, ctxFor(call), allowed));
  }
  return out;
}

async function executeGuarded(
  run: MemoryRun,
  input: MemoryAgentInput,
  call: AccumulatedToolCall,
  ctx: ToolContext,
  allowed: Set<string>,
): Promise<ToolExecution> {
  if (!allowed.has(call.name)) {
    return {
      name: call.name,
      callId: call.id,
      args: {},
      result: { output: `Tool “${call.name}” is not available to the memory agent.`, isError: true },
      durationMs: 0,
    };
  }
  const refusal = guardWrite(call, input.memoryDir);
  if (refusal) {
    return {
      name: call.name,
      callId: call.id,
      args: {},
      result: { output: refusal, isError: true },
      durationMs: 0,
    };
  }
  return executeTool(call.name, call.id, call.args, ctx);
}
