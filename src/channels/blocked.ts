/**
 * Tools that only work inside the Mistgram app.
 *
 * A channel conversation has no dialog, no composer upload button and no side panel, so the
 * agent must never wait for an in-app interaction there. `attach_files` and `generate_speech`
 * stay available on purpose: they are how files and voice clips reach the connected channel.
 */
export const CHANNEL_BLOCKED_TOOLS = new Set([
  "ask_for_something",
  "ask_question_to_user",
  "submit_plan",
  "show_artifact_to_user",
  "present_design",
  "present_slides",
  "embed_url",
  "connect_applications_connectors",
  "connect_local_mcp_server",
  "connect_remote_mcp",
  "delegate_task_or_send_message",
  "get_team_members_status",
  "list_agent_team_members",
]);

