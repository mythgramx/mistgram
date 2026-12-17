import type { z } from "zod";
import type { SubAgentRuntime } from "../subagents/types.ts";
import type { TeamToolRuntime } from "../teams/types.ts";
import type { AgentEvent } from "../session/events.ts";

export interface ToolModelInfo {
  vision?: boolean | null;
  tools?: boolean | null;
  reasoning?: boolean | null;
  contextWindow?: number | null;
}

export interface ToolContext {
  /** Absolute workspace root for the session. */
  workspace: string;
  sessionId: string;
  signal: AbortSignal;
  model: ToolModelInfo;
  /** Live stdout/stderr for long-running tools (shell). */
  onProgress?: (chunk: string, stream: "stdout" | "stderr") => void;
  /** Images produced by a tool (read_image) that must be attached to the next user turn. */
  onImages?: (images: string[]) => void;
  registerChild?: (kill: () => void) => void;
  /** Available to the main agent so call_sub_agents can run isolated sub-agent sessions. */
  subAgents?: SubAgentRuntime;
  /** Native tool call id, so long-running tools can link their own progress views. */
  toolCallId?: string;
  /** Emit a session event (attached files, interactive user-input requests). */
  emit?: (event: AgentEvent) => void;
  /** MCP servers this agent may use; sub-agents get a restricted set. */
  mcpServers?: Set<string> | null;
  /** Present only when the agent is a leader or member of a multi-agent team. */
  team?: TeamToolRuntime;
}

export interface ToolResult {
  output: string;
  isError?: boolean;
  images?: string[];
}

export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  /** Read-only tools may run concurrently and never mutate the filesystem. */
  readOnly?: boolean;
  execute: (args: z.infer<S>, ctx: ToolContext) => Promise<ToolResult | string>;
}

export function defineTool<S extends z.ZodType>(def: ToolDef<S>): ToolDef<S> {
  return def;
}

export function ok(output: string): ToolResult {
  return { output };
}

export function fail(output: string): ToolResult {
  return { output, isError: true };
}
