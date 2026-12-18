import { ALL_TOOLS } from "../tools/index.ts";
import { TEAM_TOOL_NAMES } from "../teams/types.ts";

/** Tools a sub-agent must never receive: it cannot create/call other agents or present assets. */
export const SUB_AGENT_BLOCKED_TOOLS = new Set([
  "create_sub_agent",
  "call_sub_agents",
  "call_sub_agent",
  "list_sub_agents",
  "show_artifact_to_user",
  "present_design",
  "present_slides",
  "attach_files",
  "ask_for_something",
  "ask_question_to_user",
  "embed_url",
  "read_todos",
  "todo_write",
  "submit_plan",
  "list_available_application_connectors",
  "connect_applications_connectors",
  "list_available_mcp_servers",
  "connect_local_mcp_server",
  "connect_remote_mcp",
  // Schedule management is user-facing: a sub-agent must never create or change automations.
  "schedule_create",
  "schedule_list",
  "schedule_get",
  "schedule_update",
  "schedule_control",
  "schedule_run_now",
  "schedule_delete",
  // The audio player lives in the main chat, so a sub-agent cannot deliver a spoken answer.
  "generate_speech",
  // External ACP agents are user-facing connections: only the main agent may manage or call them.
  "list_available_acp_agents",
  "connect_acp_agents",
  "call_connected_acp_agents",
  "start_new_acp_agent_session",
  "Interrupt_acp_agent",
  "delete_acp_agents",
  ...TEAM_TOOL_NAMES,
]);

export interface AssignableTool {
  name: string;
  description: string;
}

/** Every tool the UI may assign to a sub-agent. */
export function assignableTools(): AssignableTool[] {
  return ALL_TOOLS.filter((tool) => !SUB_AGENT_BLOCKED_TOOLS.has(tool.name)).map((tool) => ({
    name: tool.name,
    description: tool.description,
  }));
}

export function assignableToolNames(): string[] {
  return assignableTools().map((tool) => tool.name);
}

export function defaultSubAgentTools(): string[] {
  return assignableToolNames();
}

/**
 * Intersect the stored selection with the assignable tools and drop `read_image` when the active
 * model cannot accept image input.
 */
export function allowedToolNames(selected: string[], vision?: boolean | null): string[] {
  const assignable = new Set(assignableToolNames());
  const chosen = [...new Set(selected.filter((name) => assignable.has(name)))];
  return vision === false ? chosen.filter((name) => name !== "read_image") : chosen;
}
