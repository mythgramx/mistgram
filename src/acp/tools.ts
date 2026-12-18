/**
 * Tools that only work inside the Mistgram app: they wait for a dialog, upload through the composer,
 * or render in the side panel. An editor supplies its own UI, so these are hidden from ACP sessions.
 */
export const ACP_BLOCKED_TOOLS = new Set([
  "ask_for_something",
  "ask_question_to_user",
  "submit_plan",
  "attach_files",
  "show_artifact_to_user",
  "present_design",
  "present_slides",
  "embed_url",
  // Audio playback and the Piper install belong to the app's chat, not to an editor session.
  "generate_speech",
  "list_available_application_connectors",
  "connect_applications_connectors",
  "connect_local_mcp_server",
  "connect_remote_mcp",
  "delegate_task_or_send_message",
  "get_team_members_status",
  "list_agent_team_members",
]);

export function acpAllowedTools(selected: string[]): string[] {
  return selected.filter((name) => !ACP_BLOCKED_TOOLS.has(name));
}
