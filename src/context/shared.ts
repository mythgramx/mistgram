import type { ChatMessage } from "../providers/types.ts";

export const CONTEXT_SUMMARY_HEADER = "[Context summary — earlier conversation compacted automatically]";

/** Rough token estimate. Providers do not share tokenizers, so 4 chars/token is the safe default. */
export function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function messageText(message: ChatMessage): string {
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .filter((part) => part.type === "text")
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("\n");
  }
  return "";
}

export function estimateMessageTokens(message: ChatMessage): number {
  let chars = messageText(message).length;
  for (const call of message.tool_calls ?? []) {
    chars += call.function.name.length + call.function.arguments.length;
  }
  let images = 0;
  if (Array.isArray(message.content)) {
    images = message.content.filter((part) => part.type === "image_url").length;
  }
  return Math.ceil(chars / 4) + images * 85 + 4;
}

export function estimateConversationTokens(messages: ChatMessage[], system = "", extraTokens = 0): number {
  let total = estimateTextTokens(system) + extraTokens;
  for (const message of messages) total += estimateMessageTokens(message);
  return total;
}

/**
 * Vision attachments are appended as a synthetic `user` message after the tool result. It is part
 * of the agent's own turn, not the user's latest input, so the context split must skip it.
 */
function isSyntheticImageMessage(message: ChatMessage): boolean {
  if (message.role !== "user" || !Array.isArray(message.content)) return false;
  if (!message.content.some((part) => part.type === "image_url")) return false;
  return messageText(message).trim().startsWith("Image returned by ");
}

function isContextSummaryMessage(message: ChatMessage): boolean {
  return message.role === "user" && messageText(message).trim().startsWith(CONTEXT_SUMMARY_HEADER);
}

/** Index of the newest real user prompt. Everything before it is removable old context. */
export function latestUserIndex(messages: ChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== "user" || isSyntheticImageMessage(message) || isContextSummaryMessage(message)) continue;
    if (messageText(message).trim()) return i;
  }
  return messages.length;
}

export interface ConversationSplit {
  latestUserIndex: number;
  tailStart: number;
  removeStart: number;
  removeEnd: number;
  removable: ChatMessage[];
  tail: ChatMessage[];
  /** Latest user prompt when it sits before the removable block (single long agent turn). */
  keptLatestUser: ChatMessage | null;
}

/**
 * Splits a conversation into old context and the protected tail.
 *
 * In a normal chat the newest user prompt and everything after it are protected. When the newest
 * prompt is the first message (one long turn with many tool iterations), only the newest assistant
 * block is protected and the older tool iterations become removable, so compaction can still run
 * without touching the latest input.
 */
export function splitConversation(messages: ChatMessage[]): ConversationSplit {
  const latest = latestUserIndex(messages);
  let lastAssistant = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "assistant") {
      lastAssistant = i;
      break;
    }
  }

  const tailStart = latest === 0 && lastAssistant > 0 ? lastAssistant : latest;
  const removeStart = latest === 0 && tailStart > 0 ? 1 : 0;
  const removeEnd = latest === 0 ? tailStart : latest;

  return {
    latestUserIndex: latest,
    tailStart,
    removeStart,
    removeEnd,
    removable: messages.slice(removeStart, removeEnd),
    tail: messages.slice(tailStart),
    keptLatestUser: removeStart > 0 && latest < messages.length ? messages[latest] ?? null : null,
  };
}

/**
 * Compaction split: keep the latest real user prompt and the newest assistant/tool block.
 * Older turns and older tool iterations of the current turn are removable. The latest prompt is
 * re-inserted after the summary, so it is never sent to the summary agent.
 */
export function splitForCompaction(messages: ChatMessage[]): ConversationSplit {
  const latest = latestUserIndex(messages);
  if (latest >= messages.length) {
    return {
      latestUserIndex: latest,
      tailStart: 0,
      removeStart: 0,
      removeEnd: 0,
      removable: [],
      tail: messages,
      keptLatestUser: null,
    };
  }
  let lastAssistant = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "assistant") {
      lastAssistant = i;
      break;
    }
  }
  const removeEnd = Math.max(latest, lastAssistant);
  const tailStart = lastAssistant > latest ? lastAssistant : latest;
  return {
    latestUserIndex: latest,
    tailStart,
    removeStart: 0,
    removeEnd,
    removable: messages.slice(0, removeEnd),
    tail: messages.slice(tailStart),
    keptLatestUser: latest < removeEnd ? messages[latest] ?? null : null,
  };
}

const MAX_MESSAGE_CHARS = 6_000;

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n… [truncated ${text.length - max} chars]`;
}

/** Flatten a conversation into a readable transcript for the compaction agent. */
export function formatTranscript(messages: ChatMessage[], maxChars: number): string {
  const lines: string[] = [];
  for (const message of messages) {
    const text = messageText(message).trim();
    if (message.role === "tool") {
      lines.push(`Tool result${message.name ? ` (${message.name})` : ""}:\n${clip(text, MAX_MESSAGE_CHARS)}`);
      continue;
    }
    if (message.role === "assistant") {
      const parts: string[] = [];
      if (text) parts.push(clip(text, MAX_MESSAGE_CHARS));
      for (const call of message.tool_calls ?? []) {
        parts.push(`[tool call] ${call.function.name}(${clip(call.function.arguments, 2_000)})`);
      }
      if (parts.length) lines.push(`Assistant:\n${parts.join("\n")}`);
      continue;
    }
    if (message.role === "user") {
      lines.push(`User:\n${clip(text, MAX_MESSAGE_CHARS)}`);
    }
  }

  let transcript = lines.join("\n\n");
  if (transcript.length > maxChars) {
    transcript = `[Earlier part of this transcript was truncated to fit the summarizer context]\n\n${transcript.slice(
      transcript.length - maxChars,
    )}`;
  }
  return transcript;
}

export function contextSummaryMessage(summary: string): ChatMessage {
  return { role: "user", content: `${CONTEXT_SUMMARY_HEADER}\n${summary.trim()}` };
}

/** Budget in characters for the transcript handed to the summary agent (~half the model window). */
export function transcriptBudget(contextWindow: number | null): number {
  const window = contextWindow && contextWindow > 0 ? contextWindow : 128_000;
  return Math.max(8_000, Math.floor(window * 2));
}
