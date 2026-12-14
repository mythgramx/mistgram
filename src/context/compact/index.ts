import type { ChatMessage } from "../../providers/types.ts";
import { createLogger } from "../../util/logger.ts";
import {
  contextSummaryMessage,
  estimateConversationTokens,
  formatTranscript,
  messageText,
  splitForCompaction,
  transcriptBudget,
} from "../shared.ts";
import type { ManageContextInput, ManageContextResult } from "../index.ts";
import type { ContextSettings } from "../index.ts";
import { contextRunManager } from "./manager.ts";

const log = createLogger("context-compact");

/**
 * Replace everything before the latest user input with a summary produced by a separate agent.
 * The system prompt and the latest input (plus the current turn's tool traffic) are untouched.
 */
export async function compactContext(
  input: ManageContextInput,
  settings: ContextSettings,
): Promise<ManageContextResult> {
  const split = splitForCompaction(input.messages);
  const { removable, removeStart, keptLatestUser, tail, latestUserIndex } = split;
  const beforeTokens = estimateConversationTokens(input.messages, input.system, input.toolsTokens ?? 0);
  const unchanged: ManageContextResult = {
    messages: input.messages,
    changed: false,
    beforeTokens,
    afterTokens: beforeTokens,
  };
  if (!removable.length) return unchanged;

  const transcriptMessages = keptLatestUser
    ? removable.filter((_, index) => index !== latestUserIndex)
    : removable;
  const transcript = formatTranscript(transcriptMessages, transcriptBudget(input.contextWindow));
  if (!transcript.trim()) return unchanged;

  const run = await contextRunManager.createRun({
    sessionId: input.sessionId,
    parentKind: input.parentKind,
    parentId: input.parentId,
    method: "compaction",
    workspace: input.workspace,
    providerId: input.provider.id,
    modelId: input.model.id,
    contextWindow: input.contextWindow,
    inputTokens: beforeTokens,
    messagesBefore: input.messages.length,
  });

  input.emit?.({
    type: "context",
    action: "compacting",
    method: "compaction",
    runId: run.id,
    beforeTokens,
    afterTokens: beforeTokens,
    removedMessages: removable.length,
    threshold: settings.compactThreshold,
    contextWindow: input.contextWindow ?? null,
  });

  const result = await contextRunManager.startRun(run, {
    provider: input.provider,
    model: input.model,
    reasoningEffort: input.reasoningEffort ?? null,
    temperature: input.temperature ?? null,
    transcript,
    signal: input.signal,
  });

  if (input.signal?.aborted) throw new DOMException("Aborted", "AbortError");

  if (result.isError || !result.summary.trim()) {
    if (run.status === "aborted") {
      log.debug(`compaction run ${run.id} aborted by the user; keeping the context unchanged`);
      return { ...unchanged, runId: run.id, skipFallback: true };
    }
    log.warn(`compaction run ${run.id} failed; falling back to sliding removal`);
    return { ...unchanged, runId: run.id };
  }

  const summary = result.summary.trim();
  const messages: ChatMessage[] = [
    contextSummaryMessage(summary),
    ...(keptLatestUser ? [keptLatestUser] : []),
    ...tail,
  ];
  const afterTokens = estimateConversationTokens(messages, input.system, input.toolsTokens ?? 0);
  if (afterTokens >= beforeTokens) {
    log.warn(`compaction run ${run.id} did not reduce the context; falling back to sliding removal`);
    return { ...unchanged, runId: run.id };
  }

  run.inputTokens = beforeTokens;
  run.summaryTokens = Math.ceil(summary.length / 4);
  run.messagesAfter = messages.length;
  await contextRunManager.flushRun(run, true).catch(() => {});

  input.emit?.({
    type: "context_compacted",
    summary,
    summaryMessage: messageText(messages[0]),
    removedCount: removable.length,
    removeStart,
    keptLatestUserIndex: keptLatestUser ? latestUserIndex : null,
    runId: run.id,
    beforeTokens,
    afterTokens,
    threshold: settings.compactThreshold,
    contextWindow: input.contextWindow ?? null,
  });

  return {
    messages,
    changed: true,
    method: "compaction",
    runId: run.id,
    beforeTokens,
    afterTokens,
    removedCount: removable.length,
    removeStart,
  };
}
