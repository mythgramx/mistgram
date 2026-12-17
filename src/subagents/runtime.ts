import type { ChatMessage, ModelInfo, ProviderConfig } from "../providers/types.ts";
import { subAgentManager } from "./manager.ts";
import { getSubAgent, readSubAgentPrompt, subAgentOutputPath } from "./store.ts";
import { allowedToolNames } from "./tools.ts";
import { subAgentToolkitSlugs } from "../composio/catalog.ts";
import { mcpSubAgentServerIds } from "../mcp/manager.ts";
import { loadMemorySettings } from "../memory/index.ts";
import type { SubAgentCallResult, SubAgentRuntime } from "./types.ts";

export interface SubAgentRuntimeOptions {
  workspace: string;
  sessionId: string;
  provider: ProviderConfig;
  model: ModelInfo;
  reasoningEffort?: string | null;
  temperature?: number | null;
  maxTokens?: number | null;
  contextWindow?: number | null;
  getSignal: () => AbortSignal;
  getConversation: () => ChatMessage[];
  onRunStarted?: (info: { runId: string; agent: string; toolCallId?: string }) => void;
}

const MAX_CONTEXT_CHARS = 20_000;
const MAX_MESSAGE_CHARS = 2_000;

function contentText(message: ChatMessage): string {
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .filter((part) => part.type === "text")
      .map((part) => (part.type === "text" ? part.text : ""))
      .join(" ");
  }
  return "";
}

function formatConversation(messages: ChatMessage[]): string {
  const lines: string[] = [];
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const text = contentText(message).trim();
    if (!text) continue;
    const clipped = text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}…` : text;
    lines.push(`${message.role === "user" ? "User" : "Assistant"}: ${clipped}`);
  }
  let joined = lines.join("\n\n");
  if (joined.length > MAX_CONTEXT_CHARS) joined = `${joined.slice(joined.length - MAX_CONTEXT_CHARS)}\n…`;
  return joined;
}

export function createSubAgentRuntime(opts: SubAgentRuntimeOptions): SubAgentRuntime {
  return {
    async call({ agents, wait_for_output, toolCallId }): Promise<SubAgentCallResult[]> {
      // Validate every requested agent before starting any run.
      const prepared = [];
      for (const entry of agents) {
        const agent = await getSubAgent(entry.agent);
        prepared.push({ entry, agent, systemPrompt: await readSubAgentPrompt(agent.name) });
      }

      const context = prepared.some((item) => item.entry.send_my_context)
        ? formatConversation(opts.getConversation())
        : "";
      const connectorToolkits = await subAgentToolkitSlugs().catch(() => []);
      const mcpServers = [...(await mcpSubAgentServerIds().catch(() => new Set<string>()))];
      const memorySettings = await loadMemorySettings().catch(() => ({ enabled: true, subagents: false }));
      // Sub-agents see memory only when the user enabled it for them.
      const memory = memorySettings.enabled && memorySettings.subagents;

      const results: SubAgentCallResult[] = [];
      const waiting: Promise<SubAgentCallResult>[] = [];

      for (const { entry, agent, systemPrompt } of prepared) {
        const run = await subAgentManager.createRun({
          subAgent: agent.name,
          sessionId: opts.sessionId,
          task: entry.task,
          workspace: opts.workspace,
          providerId: opts.provider.id,
          modelId: opts.model.id,
          contextWindow: opts.contextWindow ?? opts.model.contextWindow ?? null,
          background: !wait_for_output,
        });
        opts.onRunStarted?.({ runId: run.id, agent: agent.name, toolCallId });

        const input = {
          provider: opts.provider,
          model: opts.model,
          reasoningEffort: opts.reasoningEffort ?? null,
          temperature: opts.temperature ?? null,
          maxTokens: opts.maxTokens ?? null,
          systemPrompt,
          task: entry.task,
          context: entry.send_my_context ? context : "",
          allowedTools: allowedToolNames(agent.tools, opts.model.vision),
          connectorToolkits,
          mcpServers,
          memory,
        };

        if (!wait_for_output) {
          void subAgentManager.launch(run, input);
          results.push({
            runId: run.id,
            agent: agent.name,
            status: "started",
            output: "",
            outputPath: subAgentOutputPath(agent.name, run.id),
          });
          continue;
        }

        const signal = opts.getSignal();
        const onAbort = () => run.abort();
        if (signal.aborted) run.abort();
        else signal.addEventListener("abort", onAbort, { once: true });
        waiting.push(
          subAgentManager.startRun(run, input).then((result) => ({
            runId: run.id,
            agent: agent.name,
            status: result.isError ? ("error" as const) : ("done" as const),
            output: result.output,
            outputPath: result.outputPath,
          })).finally(() => signal.removeEventListener("abort", onAbort)),
        );
      }

      if (waiting.length) results.push(...(await Promise.all(waiting)));
      return results;
    },
  };
}
