import { z } from "zod";
import type { ToolContext, ToolDef, ToolResult } from "./types.ts";
import type { ToolSpec } from "../providers/types.ts";
import { fileWrite } from "./file_write/tool.ts";
import { fileRead } from "./file_read/tool.ts";
import { fileList } from "./file_list/tool.ts";
import { readDirectory } from "./read_directory/tool.ts";
import { grep } from "./grep/tool.ts";
import { astgrep } from "./astgrep/tool.ts";
import { glob } from "./glob/tool.ts";
import { lspTool } from "./lsp/tool.ts";
import { strReplace } from "./str_replace/tool.ts";
import { applyPatch } from "./apply_patch/tool.ts";
import { readImage } from "./read_image/tool.ts";
import { scanQrCode } from "./scan_qr_code/tool.ts";
import { fetchTextFromImage } from "./fetch_text_from_image/tool.ts";
import { generateSpeech } from "./generate_speech/tool.ts";
import { webSearchTool } from "./web_search/tool.ts";
import { imageSearchTool } from "./image_search/tool.ts";
import { githubRepositorySearchTool } from "./github_repository_search/tool.ts";
import { fatchWebUrlsTool } from "./fatch_web_urls/tool.ts";
import { createSkillTool } from "./create_skill/tool.ts";
import { listSkillsTool } from "./list_skills/tool.ts";
import { shallTool } from "./shall_tool/tool.ts";
import { saveArtifactsTool } from "./save_artifacts/tool.ts";
import { listArtifactsTool } from "./list_artifacts/tool.ts";
import { showArtifactToUserTool } from "./show_artifact_to_user/tool.ts";
import { organizeSlidesTool } from "./organize_slides/tool.ts";
import { manageSlidesTool } from "./manage_slides/tool.ts";
import { presentSlidesTool } from "./present_slides/tool.ts";
import { presentDesignTool } from "./present_design/tool.ts";
import { createSubAgentTool } from "./create_sub_agent/tool.ts";
import { callSubAgentsTool } from "./call_sub_agents/tool.ts";
import { listSubAgentsTool } from "./list_sub_agents/tool.ts";
import { attachFilesTool } from "./attach_files/tool.ts";
import { askForSomethingTool } from "./ask_for_something/tool.ts";
import { askQuestionToUserTool } from "./ask_question_to_user/tool.ts";
import { embedUrlTool } from "./embed_url/tool.ts";
import { readTodosTool } from "./read_todos/tool.ts";
import { todoWriteTool } from "./todo_write/tool.ts";
import { submitPlanTool } from "./submit_plan/tool.ts";
import { listAvailableConnectorsTool } from "./list_available_application_connectors/tool.ts";
import { connectApplicationsConnectorsTool } from "./connect_applications_connectors/tool.ts";
import { listAvailableMcpServersTool } from "./list_available_mcp_servers/tool.ts";
import { connectLocalMcpServerTool } from "./connect_local_mcp_server/tool.ts";
import { connectRemoteMcpTool } from "./connect_remote_mcp/tool.ts";
import { memorySearchTool } from "./memory_search/tool.ts";
import { knowledgeSearchTool } from "./knowledge_search/tool.ts";
import { delegateTaskOrSendMessageTool } from "./delegate_task_or_send_message/tool.ts";
import { scheduleCreateTool } from "./schedule_create/tool.ts";
import { scheduleListTool } from "./schedule_list/tool.ts";
import { scheduleGetTool } from "./schedule_get/tool.ts";
import { scheduleUpdateTool } from "./schedule_update/tool.ts";
import { scheduleControlTool } from "./schedule_control/tool.ts";
import { scheduleRunNowTool } from "./schedule_run_now/tool.ts";
import { scheduleDeleteTool } from "./schedule_delete/tool.ts";
import { listAvailableAcpAgentsTool } from "./list_available_acp_agents/tool.ts";
import { connectAcpAgentsTool } from "./connect_acp_agents/tool.ts";
import { callConnectedAcpAgentsTool } from "./call_connected_acp_agents/tool.ts";
import { startNewAcpAgentSessionTool } from "./start_new_acp_agent_session/tool.ts";
import { interruptAcpAgentTool } from "./Interrupt_acp_agent/tool.ts";
import { deleteAcpAgentsTool } from "./delete_acp_agents/tool.ts";
import { getTeamMembersStatusTool } from "./get_team_members_status/tool.ts";
import { listAgentTeamMembersTool } from "./list_agent_team_members/tool.ts";
import { TEAM_TOOL_NAMES } from "../teams/types.ts";
import { CHANNEL_BLOCKED_TOOLS } from "../channels/blocked.ts";
import {
  composioToolSpecs,
  executeRegisteredComposioTool,
  isComposioTool,
} from "../composio/tools.ts";
import { executeMcpTool, isMcpTool, mcpToolSpecs } from "../mcp/manager.ts";

export const ALL_TOOLS: ToolDef[] = [
  fileWrite,
  fileRead,
  fileList,
  readDirectory,
  grep,
  astgrep,
  glob,
  lspTool,
  strReplace,
  applyPatch,
  readImage,
  scanQrCode,
  fetchTextFromImage,
  generateSpeech,
  webSearchTool,
  imageSearchTool,
  githubRepositorySearchTool,
  fatchWebUrlsTool,
  createSkillTool,
  listSkillsTool,
  shallTool,
  saveArtifactsTool,
  listArtifactsTool,
  showArtifactToUserTool,
  organizeSlidesTool,
  manageSlidesTool,
  presentSlidesTool,
  presentDesignTool,
  createSubAgentTool,
  callSubAgentsTool,
  listSubAgentsTool,
  attachFilesTool,
  askForSomethingTool,
  askQuestionToUserTool,
  embedUrlTool,
  readTodosTool,
  todoWriteTool,
  submitPlanTool,
  listAvailableConnectorsTool,
  connectApplicationsConnectorsTool,
  listAvailableMcpServersTool,
  connectLocalMcpServerTool,
  connectRemoteMcpTool,
  memorySearchTool,
  knowledgeSearchTool,
  delegateTaskOrSendMessageTool,
  getTeamMembersStatusTool,
  listAgentTeamMembersTool,
  scheduleCreateTool,
  scheduleListTool,
  scheduleGetTool,
  scheduleUpdateTool,
  scheduleControlTool,
  scheduleRunNowTool,
  scheduleDeleteTool,
  listAvailableAcpAgentsTool,
  connectAcpAgentsTool,
  callConnectedAcpAgentsTool,
  startNewAcpAgentSessionTool,
  interruptAcpAgentTool,
  deleteAcpAgentsTool,
] as ToolDef[];

const byName = new Map(ALL_TOOLS.map((t) => [t.name, t]));

export function getTool(name: string): ToolDef | undefined {
  return byName.get(name);
}

/** JSON Schema straight from the Zod definition — native function calling only. */
export function zodToJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: "input", target: "draft-7" }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

export interface ToolSpecFeatures {
  /** When false, `memory_search` is not offered (memory turned off in settings). */
  memory?: boolean;
  /** When false, the three multi-agent coordination tools are not offered. */
  team?: boolean;
  /** When false, `generate_speech` is not offered (Piper is not installed). */
  speech?: boolean;
  /** Channel sessions hide tools that need the app's own dialogs and side panels. */
  channel?: boolean;
}

export function toolSpecs(
  model: { vision?: boolean | null },
  allowed?: Iterable<string>,
  connectorToolkits?: Set<string> | null,
  mcpServers?: Set<string> | null,
  features?: ToolSpecFeatures,
): ToolSpec[] {
  const allow = allowed ? new Set(allowed) : null;
  const base = ALL_TOOLS.filter((t) => (t.name === "read_image" ? model.vision !== false : true))
    .filter((t) => (t.name === "memory_search" ? features?.memory !== false : true))
    .filter((t) => (TEAM_TOOL_NAMES.has(t.name) ? features?.team === true : true))
    .filter((t) => (t.name === "generate_speech" ? features?.speech !== false : true))
    .filter((t) => (features?.channel === true ? !CHANNEL_BLOCKED_TOOLS.has(t.name) : true))
    .filter((t) => !allow || allow.has(t.name))
    .map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: zodToJsonSchema(t.schema),
      },
    }));
  const seen = new Set(base.map((spec) => spec.function.name));
  const connectorSpecs = composioToolSpecs(connectorToolkits).filter(
    (spec) => !seen.has(spec.function.name),
  );
  for (const spec of connectorSpecs) seen.add(spec.function.name);
  const mcpSpecs = mcpToolSpecs(mcpServers).filter((spec) => !seen.has(spec.function.name));
  return [...base, ...connectorSpecs, ...mcpSpecs];
}

export interface ToolExecution {
  name: string;
  callId: string;
  args: Record<string, unknown>;
  result: ToolResult;
  durationMs: number;
}

export async function executeTool(name: string, callId: string, rawArgs: string, ctx: ToolContext): Promise<ToolExecution> {
  const tool = byName.get(name);
  const started = Date.now();
  if (!tool && !isComposioTool(name) && !isMcpTool(name)) {
    return {
      name,
      callId,
      args: {},
      result: { output: `Unknown tool: ${name}. Available tools: ${ALL_TOOLS.map((t) => t.name).join(", ")}`, isError: true },
      durationMs: 0,
    };
  }
  let args: unknown;
  try {
    args = rawArgs.trim() ? JSON.parse(rawArgs) : {};
  } catch (err) {
    return {
      name,
      callId,
      args: {},
      result: { output: `Invalid JSON arguments for ${name}: ${(err as Error).message}`, isError: true },
      durationMs: Date.now() - started,
    };
  }
  if (!tool && isMcpTool(name)) {
    try {
      const output = await executeMcpTool(name, args as Record<string, unknown>, {
        signal: ctx.signal,
        onImages: ctx.onImages,
        allowedServers: ctx.mcpServers ?? null,
      });
      return {
        name,
        callId,
        args: args as Record<string, unknown>,
        result: { output },
        durationMs: Date.now() - started,
      };
    } catch (err) {
      return {
        name,
        callId,
        args: args as Record<string, unknown>,
        result: { output: `${name} failed: ${(err as Error).message}`, isError: true },
        durationMs: Date.now() - started,
      };
    }
  }
  if (!tool) {
    try {
      const output = await executeRegisteredComposioTool(name, args as Record<string, unknown>);
      return {
        name,
        callId,
        args: args as Record<string, unknown>,
        result: { output },
        durationMs: Date.now() - started,
      };
    } catch (err) {
      return {
        name,
        callId,
        args: args as Record<string, unknown>,
        result: { output: `${name} failed: ${(err as Error).message}`, isError: true },
        durationMs: Date.now() - started,
      };
    }
  }
  const parsed = tool.schema.safeParse(args);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    return {
      name,
      callId,
      args: args as Record<string, unknown>,
      result: { output: `Invalid arguments for ${name}: ${issues}`, isError: true },
      durationMs: Date.now() - started,
    };
  }
  try {
    const result = await tool.execute(parsed.data, ctx);
    return {
      name,
      callId,
      args: parsed.data as Record<string, unknown>,
      result: typeof result === "string" ? { output: result } : result,
      durationMs: Date.now() - started,
    };
  } catch (err) {
    return {
      name,
      callId,
      args: parsed.data as Record<string, unknown>,
      result: { output: `${name} failed: ${(err as Error).message}`, isError: true },
      durationMs: Date.now() - started,
    };
  }
}

export { killSessionShells, killAllShells } from "./shall_tool/shell.ts";
export type { ToolContext, ToolDef, ToolResult };
