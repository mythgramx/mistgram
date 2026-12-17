import type { ChatMessage, ModelInfo, ProviderConfig } from "../providers/types.ts";
import type { AgentEvent } from "../session/events.ts";
import { repo } from "../db/repo.ts";
import { createLogger } from "../util/logger.ts";
import { estimateConversationTokens } from "./shared.ts";
import { slideConversation } from "./sliding/index.ts";
import { compactContext } from "./compact/index.ts";

const log = createLogger("context");

export const CONTEXT_METHODS = ["off", "sliding", "compaction"] as const;
export type ContextMethod = (typeof CONTEXT_METHODS)[number];

export interface ContextSettings {
  method: ContextMethod;
  /** Percentage of the context window that triggers compaction. */
  compactThreshold: number;
  /** Percentage of the context window that triggers sliding removal. */
  slidingThreshold: number;
  /** Percentage of the current context removed by one sliding pass. */
  slidingRemovePercent: number;
  /** Apply the same policy to sub-agent runs. */
  subagents: boolean;
}

export const DEFAULT_CONTEXT_SETTINGS: ContextSettings = {
  method: "compaction",
  compactThreshold: 90,
  slidingThreshold: 99,
  slidingRemovePercent: 30,
  subagents: true,
};

function clampPercent(value: unknown, fallback: number, min = 1): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(100, Math.max(min, Math.round(parsed)));
}

export function normalizeContextSettings(raw: Record<string, unknown>): ContextSettings {
  const method = CONTEXT_METHODS.includes(raw.method as ContextMethod)
    ? (raw.method as ContextMethod)
    : DEFAULT_CONTEXT_SETTINGS.method;
  return {
    method,
    compactThreshold: clampPercent(raw.compactThreshold, DEFAULT_CONTEXT_SETTINGS.compactThreshold),
    slidingThreshold: clampPercent(raw.slidingThreshold, DEFAULT_CONTEXT_SETTINGS.slidingThreshold),
    slidingRemovePercent: clampPercent(raw.slidingRemovePercent, DEFAULT_CONTEXT_SETTINGS.slidingRemovePercent, 5),
    subagents:
      raw.subagents === undefined
        ? DEFAULT_CONTEXT_SETTINGS.subagents
        : raw.subagents !== false && raw.subagents !== "false" && Boolean(raw.subagents),
  };
}

/** Read the shared context policy from settings. */
export async function loadContextSettings(): Promise<ContextSettings> {
  const read = async (key: string) => {
    const raw = await repo.getSetting(key);
    if (raw === null || raw === "") return undefined;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return raw;
    }
  };
  return normalizeContextSettings({
    method: await read("context_method"),
    compactThreshold: await read("context_compact_threshold"),
    slidingThreshold: await read("context_sliding_threshold"),
    slidingRemovePercent: await read("context_sliding_remove_percent"),
    subagents: await read("context_subagents"),
  });
}

export interface ManageContextInput {
  sessionId: string | null;
  parentKind: "chat" | "subagent" | "team";
  parentId: string | null;
  /** Conversation without the system prompt. */
  messages: ChatMessage[];
  system: string;
  contextWindow: number | null;
  workspace: string;
  provider: ProviderConfig;
  model: ModelInfo;
  reasoningEffort?: string | null;
  temperature?: number | null;
  maxTokens?: number | null;
  /** Estimated tokens taken by the tool schemas in the request. */
  toolsTokens?: number;
  signal?: AbortSignal;
  emit?: (event: AgentEvent) => void;
  /** Pre-loaded policy; avoids a DB read on every model call. */
  settings?: ContextSettings;
}

export interface ManageContextResult {
  messages: ChatMessage[];
  changed: boolean;
  method?: "sliding" | "compaction";
  runId?: string;
  beforeTokens: number;
  afterTokens: number;
  removedCount?: number;
  /** Index in the conversation where the removed block started (0 for normal chats, 1 for tool loops). */
  removeStart?: number;
  /** The user aborted the summary run; leave the context as it is instead of falling back. */
  skipFallback?: boolean;
}

/**
 * Apply the configured context policy before a model call. Returns the conversation to send.
 * The system prompt and the latest user input are never removed by either method.
 */
export async function manageContext(input: ManageContextInput): Promise<ManageContextResult> {
  const settings = input.settings ?? (await loadContextSettings());
  const beforeTokens = estimateConversationTokens(input.messages, input.system, input.toolsTokens ?? 0);
  const unchanged: ManageContextResult = { messages: input.messages, changed: false, beforeTokens, afterTokens: beforeTokens };
  const contextWindow =
    input.contextWindow && input.contextWindow > 0
      ? input.contextWindow
      : input.model.contextWindow && input.model.contextWindow > 0
        ? input.model.contextWindow
        : null;
  const scopedInput: ManageContextInput = contextWindow ? { ...input, contextWindow } : input;

  if (settings.method === "off") return unchanged;
  if (input.parentKind === "subagent" && !settings.subagents) return unchanged;
  if (!contextWindow) return unchanged;
  if (!input.messages.length) return unchanged;

  const percent = (beforeTokens / contextWindow) * 100;

  if (settings.method === "compaction") {
    if (percent < settings.compactThreshold) return unchanged;
    const compacted = await compactContext(scopedInput, settings);
    if (compacted.changed || compacted.skipFallback) return compacted;
    if (input.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    log.debug(`compaction had no removable context; sliding instead (${percent.toFixed(1)}% of window)`);
    return slide(scopedInput, settings);
  }

  if (percent < settings.slidingThreshold) return unchanged;
  return slide(scopedInput, settings);
}

function slide(input: ManageContextInput, settings: ContextSettings): ManageContextResult {
  const result = slideConversation({
    messages: input.messages,
    system: input.system,
    removePercent: settings.slidingRemovePercent,
    toolsTokens: input.toolsTokens,
  });
  if (!result.changed) {
    return {
      messages: input.messages,
      changed: false,
      beforeTokens: result.beforeTokens,
      afterTokens: result.afterTokens,
    };
  }
  input.emit?.({
    type: "context_sliding",
    removedCount: result.removedCount,
    removeStart: result.removeStart,
    beforeTokens: result.beforeTokens,
    afterTokens: result.afterTokens,
    threshold: settings.slidingThreshold,
    contextWindow: input.contextWindow ?? null,
  });
  return {
    messages: result.messages,
    changed: true,
    method: "sliding",
    beforeTokens: result.beforeTokens,
    afterTokens: result.afterTokens,
    removedCount: result.removedCount,
    removeStart: result.removeStart,
  };
}
