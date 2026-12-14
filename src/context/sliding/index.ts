import type { ChatMessage } from "../../providers/types.ts";
import { estimateConversationTokens, estimateMessageTokens, splitConversation } from "../shared.ts";

export interface SlidingInput {
  messages: ChatMessage[];
  system: string;
  /** Percentage of the current context to remove, measured in estimated tokens. */
  removePercent: number;
  toolsTokens?: number;
}

export interface SlidingResult {
  messages: ChatMessage[];
  changed: boolean;
  removedCount: number;
  removeStart: number;
  beforeTokens: number;
  afterTokens: number;
}

/**
 * Number of messages to drop from the start of the removable block so that at least
 * `removeTokens` are removed. Cuts only on `groupRole` boundaries so a tool-call group is
 * never split from its tool results.
 */
export function planSlidingRemoval(
  messages: ChatMessage[],
  removeTokens: number,
  groupRole: "user" | "assistant" = "user",
): number {
  if (messages.length === 0) return 0;

  const groups: { end: number; tokens: number }[] = [];
  let start = 0;
  for (let i = 1; i < messages.length; i++) {
    if (messages[i].role !== groupRole) continue;
    let tokens = 0;
    for (let j = start; j < i; j++) tokens += estimateMessageTokens(messages[j]);
    groups.push({ end: i, tokens });
    start = i;
  }
  let tokens = 0;
  for (let j = start; j < messages.length; j++) tokens += estimateMessageTokens(messages[j]);
  groups.push({ end: messages.length, tokens });

  let removed = 0;
  let cut = 0;
  for (const group of groups) {
    removed += group.tokens;
    cut = group.end;
    if (removed >= removeTokens) break;
  }
  return cut;
}

/**
 * Sliding window: drop the oldest whole turns (never the latest user input) until roughly
 * `removePercent` of the estimated context has been removed.
 */
export function slideConversation(input: SlidingInput): SlidingResult {
  const beforeTokens = estimateConversationTokens(input.messages, input.system, input.toolsTokens ?? 0);
  const split = splitConversation(input.messages);
  const removeTokens = Math.max(1, Math.round((beforeTokens * input.removePercent) / 100));
  const groupRole = split.removeStart > 0 ? "assistant" : "user";
  const removedCount = planSlidingRemoval(split.removable, removeTokens, groupRole);
  if (removedCount <= 0) {
    return {
      messages: input.messages,
      changed: false,
      removedCount: 0,
      removeStart: split.removeStart,
      beforeTokens,
      afterTokens: beforeTokens,
    };
  }
  const messages = [
    ...input.messages.slice(0, split.removeStart),
    ...input.messages.slice(split.removeStart + removedCount),
  ];
  const afterTokens = estimateConversationTokens(messages, input.system, input.toolsTokens ?? 0);
  return {
    messages,
    changed: true,
    removedCount,
    removeStart: split.removeStart,
    beforeTokens,
    afterTokens,
  };
}
