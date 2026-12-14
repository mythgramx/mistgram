import type { ModelInfo, ProviderConfig } from "../../providers/types.ts";
import { streamWithDegradation } from "../../agents/stream.ts";
import { newId } from "../../util/ids.ts";
import type { ContextRun } from "./run.ts";

export const COMPACTION_SYSTEM_PROMPT = `You are Mistgram's context compaction agent. Another agent is running out of context and hands you the older part of its conversation. Turn that transcript into a compact, faithful working summary so the agent can continue without the original messages.

Output rules — mandatory:
- Return ONLY the final summary. No greeting, preamble, explanation, or closing line.
- Never say "Here is the summary". Never wrap the whole answer in a code fence. Never ask questions.
- Do not mention that you are summarizing or that context was compacted.
- Keep thinking in the reasoning channel. The final answer must contain only the summary.

Preserve exact values whenever they matter:
- The user's goals, requirements, constraints and preferences.
- Decisions made and why; approaches rejected and why.
- Files, directories, absolute paths, commands, identifiers, APIs and versions touched.
- Tool results that still matter (errors, outputs, test results, findings).
- Work completed, work in progress, and remaining next steps.
- Important state the agent must not lose.

Write dense, chronological bullets under short headings. Prefer specifics over prose. Keep every detail needed to continue; omit small talk and repeated narration. If earlier messages were truncated, note what is unknown only when it matters.`;

export interface CompactionAgentInput {
  provider: ProviderConfig;
  model: ModelInfo;
  reasoningEffort?: string | null;
  temperature?: number | null;
  transcript: string;
  signal?: AbortSignal;
}

function buildUserPrompt(transcript: string): string {
  return `Compact the following conversation transcript. Produce the summary now.\n\n<transcript>\n${transcript}\n</transcript>`;
}

/**
 * Run the summary agent. Reasoning is streamed as reasoning deltas and the final answer is the
 * summary only, so the UI can show the thinking in its own block.
 */
export async function runCompactionAgent(run: ContextRun, input: CompactionAgentInput): Promise<string> {
  const messageId = newId("msg");
  run.emit({ type: "message_start", messageId, role: "assistant" });

  const assistantText: string[] = [];
  let finishReason: string | null = null;
  // Abort when either the parent agent stops or the user stops this run from the UI.
  const signal = input.signal
    ? AbortSignal.any([input.signal, run.controller.signal])
    : run.controller.signal;

  const stream = streamWithDegradation({
    provider: input.provider,
    model: input.model.id,
    messages: [
      { role: "system", content: COMPACTION_SYSTEM_PROMPT },
      { role: "user", content: buildUserPrompt(input.transcript) },
    ],
    reasoningEffort: input.reasoningEffort ?? null,
    temperature: input.temperature ?? null,
    signal,
    label: `context/${run.method}`,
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
      default:
        break;
    }
  }

  run.emit({ type: "message_end", messageId, finishReason });
  run.flushDeltas();
  return assistantText.join("").trim();
}
