import type {
  AcpAgent,
  AcpAgentDraft,
  AcpAgentsResponse,
  AcpOverview,
  AcpPreset,
  AcpRunSummary,
  Automation,
  AutomationDraft,
  AutomationRun,
  AutomationsResponse,
  Artifact,
  ArtifactsResponse,
  AttachedFile,
  AttachedPreview,
  Attachment,
  ContextRunSummary,
  ConnectorAuthResponse,
  McpConnectResult,
  McpResponse,
  McpServer,
  McpTool,
  ConnectorConnectResponse,
  ConnectorsResponse,
  ConnectorStatusResponse,
  CustomAgentDetail,
  CustomAgentsResponse,
  CustomAgentToolInfo,
  Design,
  KnowledgeFileDetail,
  KnowledgeItem,
  KnowledgeRecord,
  KnowledgeResponse,
  MemoryDetail,
  MemoryFile,
  MemoryResponse,
  MemoryAgentStatus,
  DesignsResponse,
  DirListing,
  ExportPayload,
  ModelInfo,
  ProviderSummary,
  QueuedPrompt,
  SearchConfigView,
  SearchResult,
  SessionMeta,
  UserInputAnswer,
  UserInputValue,
  SessionSummary,
  SettingsResponse,
  Skill,
  SkillDetail,
  SkillsImportResult,
  SkillsResponse,
  SlideProject,
  SlidesResponse,
  Snapshot,
  Ceo,
  CeoDraft,
  CeosResponse,
  Team,
  TeamAgentDraft,
  TeamChatView,
  TeamsResponse,
  SubAgentDetail,
  SubAgentRunSummary,
  SubAgentsResponse,
  SubAgentToolInfo,
  WorkspaceFile,
  VoiceResponse,
  VoiceSettings,
  VoiceStatus,
  DownloadedVoice,
  SpeechClip,
  WorkspaceListing,
  ChannelDraft,
  ChannelView,
  ChannelsResponse,
} from "./types.ts";

const BASE = "/api";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(data?.error ?? `${res.status} ${res.statusText}`);
  return data as T;
}

export const api = {
  health: () => request<{ ok: boolean; sqlite: string; driver: string; datadir: string }>("/health"),

  sessions: () => request<{ sessions: SessionSummary[] }>("/sessions"),
  createSession: (body: {
    workspace?: string;
    providerId?: string | null;
    modelId?: string | null;
    customAgent?: string | null;
    title?: string;
  }) => request<{ session: SessionMeta }>("/sessions", { method: "POST", body: JSON.stringify(body) }),
  snapshot: (id: string) => request<Snapshot>(`/sessions/${id}`),
  sendMessage: (id: string, text: string, attachments: Attachment[] = []) =>
    request<{ ok: boolean; queued: boolean; queue?: QueuedPrompt[] }>(`/sessions/${id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text, attachments }),
    }),
  abort: (id: string) => request<{ ok: boolean }>(`/sessions/${id}/abort`, { method: "POST" }),
  removeQueued: (id: string, queueId: string) =>
    request<{ ok: boolean }>(`/sessions/${id}/queue/${encodeURIComponent(queueId)}`, { method: "DELETE" }),
  retry: (id: string) => request<{ queued: boolean }>(`/sessions/${id}/retry`, { method: "POST" }),
  fork: (id: string) => request<{ session: SessionMeta }>(`/sessions/${id}/fork`, { method: "POST" }),
  setArchived: (id: string, archived: boolean) =>
    request<{ session: SessionMeta }>(`/sessions/${id}/${archived ? "archive" : "unarchive"}`, { method: "POST" }),
  clear: (id: string, body: { all?: boolean; turnIds?: string[] }) =>
    request<Snapshot>(`/sessions/${id}/clear`, { method: "POST", body: JSON.stringify(body) }),
  exportSession: (id: string) => request<ExportPayload>(`/sessions/${id}/export`),
  importSession: (payload: ExportPayload) =>
    request<{ session: SessionMeta }>("/sessions/import", { method: "POST", body: JSON.stringify(payload) }),
  search: (q: string, sessionId?: string) =>
    request<{ query: string; results: SearchResult[] }>(
      `/search?q=${encodeURIComponent(q)}${sessionId ? `&session=${encodeURIComponent(sessionId)}` : ""}`,
    ),
  sessionAttachments: (id: string) => request<{ files: AttachedFile[] }>(`/sessions/${id}/attachments`),
  attachedPreview: (sessionId: string, fileId: string) =>
    request<AttachedPreview>(
      `/sessions/${sessionId}/attachments/${encodeURIComponent(fileId)}`,
    ),
  respondToInput: (
    sessionId: string,
    requestId: string,
    body: { action: "submit" | "reject" | "skip"; values?: UserInputValue[]; answers?: UserInputAnswer[] },
  ) =>
    request<{ ok: boolean }>(`/sessions/${sessionId}/input/${encodeURIComponent(requestId)}`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  teams: () => request<TeamsResponse>("/teams"),
  createTeam: (body: {
    name: string;
    description: string;
    logo: string | null;
    enabled: boolean;
    agents: TeamAgentDraft[];
  }) => request<{ team: Team }>("/teams", { method: "POST", body: JSON.stringify(body) }),
  updateTeam: (
    id: string,
    body: {
      name?: string;
      description?: string;
      logo?: string | null;
      enabled?: boolean;
      agents?: TeamAgentDraft[];
    },
  ) => request<{ team: Team }>(`/teams/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteTeam: (id: string) => request<{ ok: boolean }>(`/teams/${id}`, { method: "DELETE" }),
  activateTeam: (id: string) =>
    request<{ team: Team }>(`/teams/${id}/activate`, { method: "POST" }),
  deactivateTeam: (id: string) =>
    request<{ team: Team }>(`/teams/${id}/deactivate`, { method: "POST" }),
  uploadTeamAsset: (dataUrl: string) =>
    request<{ path: string; url: string }>("/teams/assets", {
      method: "POST",
      body: JSON.stringify({ dataUrl }),
    }),
  createTeamChat: (teamId: string) =>
    request<TeamChatView>(`/teams/${teamId}/chats`, { method: "POST" }),
  teamChat: (chatId: string) => request<TeamChatView>(`/teams/chats/${chatId}`),
  ceos: () => request<CeosResponse>("/ceos"),
  createCeo: (body: Omit<CeoDraft, "id">) =>
    request<{ ceo: Ceo }>("/ceos", { method: "POST", body: JSON.stringify(body) }),
  updateCeo: (id: string, body: Omit<CeoDraft, "id">) =>
    request<{ ceo: Ceo }>(`/ceos/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteCeo: (id: string) => request<{ ok: boolean }>(`/ceos/${id}`, { method: "DELETE" }),
  createCeoChat: (ceoId: string) =>
    request<TeamChatView>(`/ceos/${ceoId}/chats`, { method: "POST" }),
  updateTeamChatSettings: (
    chatId: string,
    body: { workspace?: string; providerId?: string; modelId?: string; contextWindow?: number | null },
  ) => request<TeamChatView>(`/teams/chats/${chatId}`, { method: "PATCH", body: JSON.stringify(body) }),
  teamAgentSnapshot: (chatId: string, agentId: string) =>
    request<Snapshot>(`/teams/chats/${chatId}/agents/${agentId}`),
  teamSendMessage: (chatId: string, agentId: string, text: string, attachments: Attachment[] = []) =>
    request<{ ok: boolean; delivered: "started" | "notified" }>(
      `/teams/chats/${chatId}/agents/${agentId}/messages`,
      { method: "POST", body: JSON.stringify({ text, attachments }) },
    ),
  teamAbort: (chatId: string, agentId: string) =>
    request<{ ok: boolean }>(`/teams/chats/${chatId}/agents/${agentId}/abort`, { method: "POST" }),
  teamClear: (chatId: string, agentId: string) =>
    request<{ ok: boolean }>(`/teams/chats/${chatId}/agents/${agentId}/clear`, { method: "POST" }),

  skills: () => request<SkillsResponse>("/skills"),
  skill: (name: string) => request<SkillDetail>(`/skills/${encodeURIComponent(name)}`),
  createSkill: (body: { name: string; description: string; content?: string; sourcePath?: string }) =>
    request<{ skill: Skill; skills: Skill[] }>("/skills", { method: "POST", body: JSON.stringify(body) }),
  updateSkill: (name: string, body: { description?: string; content?: string; newName?: string }) =>
    request<{ skill: Skill; skills: Skill[] }>(`/skills/${encodeURIComponent(name)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteSkill: (name: string) =>
    request<{ deleted: boolean; external: boolean; skills: Skill[] }>(`/skills/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),
  importSkills: (registry: unknown) =>
    request<SkillsImportResult>("/skills/import", { method: "POST", body: JSON.stringify({ registry }) }),
  repairSkills: () => request<SkillsResponse>("/skills/repair", { method: "POST" }),
  skillsRegistry: () =>
    request<{ registry: unknown; skillsDir: string; skillsFile: string; skills: Skill[] }>("/skills/registry"),

  artifacts: () => request<ArtifactsResponse>("/artifacts"),
  artifact: (id: string) => request<{ artifact: Artifact }>(`/artifacts/${encodeURIComponent(id)}`),
  artifactContent: (id: string) =>
    request<{ artifact: Artifact; content: string }>(`/artifacts/${encodeURIComponent(id)}?raw=1`),
  createArtifact: (body: { filePath: string; title: string; description: string; type: string }) =>
    request<{ artifact: Artifact } & ArtifactsResponse>("/artifacts", { method: "POST", body: JSON.stringify(body) }),
  updateArtifact: (id: string, body: { title?: string; description?: string }) =>
    request<{ artifact: Artifact }>(`/artifacts/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteArtifact: (id: string) =>
    request<{ deleted: boolean; artifacts: Artifact[] }>(`/artifacts/${encodeURIComponent(id)}`, { method: "DELETE" }),

  slides: () => request<SlidesResponse>("/slides"),
  slideProject: (id: string) =>
    request<{ project: SlideProject }>(`/slides/${encodeURIComponent(id)}`),
  renameSlideProject: (id: string, name: string) =>
    request<{ project: SlideProject }>(`/slides/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),
  deleteSlideProject: (id: string) =>
    request<{ deleted: boolean; projects: SlideProject[] }>(`/slides/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  designs: () => request<DesignsResponse>("/designs"),
  design: (id: string) => request<{ design: Design }>(`/designs/${encodeURIComponent(id)}`),
  updateDesign: (id: string, body: { name?: string; description?: string }) =>
    request<{ design: Design }>(`/designs/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteDesign: (id: string) =>
    request<{ deleted: boolean; designs: Design[] }>(`/designs/${encodeURIComponent(id)}`, { method: "DELETE" }),

  subAgents: () => request<SubAgentsResponse>("/subagents"),
  subAgent: (name: string) => request<SubAgentDetail>(`/subagents/${encodeURIComponent(name)}`),
  subAgentTools: () => request<{ tools: SubAgentToolInfo[] }>("/subagents/tools"),
  createSubAgent: (body: { name: string; description: string; systemPrompt: string; tools: string[] }) =>
    request<{ subAgent: SubAgentsResponse["subAgents"][number]; subAgents: SubAgentsResponse["subAgents"] }>(
      "/subagents",
      { method: "POST", body: JSON.stringify(body) },
    ),
  updateSubAgent: (
    name: string,
    body: { description?: string; systemPrompt?: string; tools?: string[]; newName?: string },
  ) =>
    request<{ subAgent: SubAgentsResponse["subAgents"][number]; subAgents: SubAgentsResponse["subAgents"] }>(
      `/subagents/${encodeURIComponent(name)}`,
      { method: "PATCH", body: JSON.stringify(body) },
    ),
  deleteSubAgent: (name: string) =>
    request<{ deleted: boolean; subAgents: SubAgentsResponse["subAgents"] }>(`/subagents/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),
  acpAgents: () => request<AcpAgentsResponse>("/acp-agents"),
  createAcpAgent: (body: AcpAgentDraft) =>
    request<{ agent: AcpAgent | null; error?: string | null }>("/acp-agents", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  connectAcpPreset: (presetId: string) =>
    request<{ agent: AcpAgent | null; preset: AcpPreset }>(
      `/acp-agents/presets/${encodeURIComponent(presetId)}/connect`,
      { method: "POST" },
    ),
  updateAcpAgent: (id: string, body: AcpAgentDraft) =>
    request<{ agent: AcpAgent | null; error?: string | null }>(`/acp-agents/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteAcpAgent: (id: string) =>
    request<{ ok: boolean }>(`/acp-agents/${encodeURIComponent(id)}`, { method: "DELETE" }),
  connectAcpAgent: (id: string) =>
    request<{ agent: AcpAgent }>(`/acp-agents/${encodeURIComponent(id)}/connect`, { method: "POST" }),
  disconnectAcpAgent: (id: string) =>
    request<{ agent: AcpAgent }>(`/acp-agents/${encodeURIComponent(id)}/disconnect`, { method: "POST" }),
  acpRuns: (sessionId: string) =>
    request<{ runs: AcpRunSummary[] }>(`/acp-agents/runs?session=${encodeURIComponent(sessionId)}`),
  acpRunSnapshot: (runId: string) =>
    request<Snapshot>(`/acp-agents/runs/${encodeURIComponent(runId)}`),

  subAgentRuns: (sessionId: string) =>
    request<{ runs: SubAgentRunSummary[] }>(`/subagents/runs?session=${encodeURIComponent(sessionId)}`),
  subAgentRunSnapshot: (runId: string) => request<Snapshot>(`/subagents/runs/${encodeURIComponent(runId)}`),

  contextRuns: (sessionId: string) =>
    request<{ runs: ContextRunSummary[] }>(`/context/runs?session=${encodeURIComponent(sessionId)}`),
  contextRunSnapshot: (runId: string) => request<Snapshot>(`/context/runs/${encodeURIComponent(runId)}`),
  abortContextRun: (runId: string) =>
    request<{ ok: boolean }>(`/context/runs/${encodeURIComponent(runId)}/abort`, { method: "POST" }),

  customAgents: () => request<CustomAgentsResponse>("/custom-agents"),
  customAgent: (name: string) => request<CustomAgentDetail>(`/custom-agents/${encodeURIComponent(name)}`),
  customAgentTools: () => request<{ tools: CustomAgentToolInfo[] }>("/custom-agents/tools"),
  createCustomAgent: (body: { name: string; description: string; systemPrompt: string; tools: string[] }) =>
    request<{ customAgent: CustomAgentsResponse["customAgents"][number]; customAgents: CustomAgentsResponse["customAgents"] }>(
      "/custom-agents",
      { method: "POST", body: JSON.stringify(body) },
    ),
  updateCustomAgent: (
    name: string,
    body: { description?: string; systemPrompt?: string; tools?: string[]; newName?: string },
  ) =>
    request<{ customAgent: CustomAgentsResponse["customAgents"][number]; customAgents: CustomAgentsResponse["customAgents"] }>(
      `/custom-agents/${encodeURIComponent(name)}`,
      { method: "PATCH", body: JSON.stringify(body) },
    ),
  deleteCustomAgent: (name: string) =>
    request<{ deleted: boolean; customAgents: CustomAgentsResponse["customAgents"] }>(
      `/custom-agents/${encodeURIComponent(name)}`,
      { method: "DELETE" },
    ),

  workspaceList: (path: string, root: string) =>
    request<WorkspaceListing>(`/workspace/list?path=${encodeURIComponent(path)}&root=${encodeURIComponent(root)}`),
  workspaceFile: (path: string, root: string) =>
    request<WorkspaceFile>(`/workspace/file?path=${encodeURIComponent(path)}&root=${encodeURIComponent(root)}`),

  setWorkspace: (id: string, workspace: string) =>
    request<{ session: SessionMeta }>(`/sessions/${id}`, { method: "PATCH", body: JSON.stringify({ workspace }) }),
  setSessionModel: (id: string, providerId: string, modelId: string) =>
    request<{ session: SessionMeta }>(`/sessions/${id}`, { method: "PATCH", body: JSON.stringify({ providerId, modelId }) }),
  rename: (id: string, title: string) =>
    request<{ session: SessionMeta }>(`/sessions/${id}`, { method: "PATCH", body: JSON.stringify({ title }) }),
  remove: (id: string) => request<{ ok: boolean }>(`/sessions/${id}`, { method: "DELETE" }),

  providers: () => request<{ providers: ProviderSummary[] }>("/providers"),
  createProvider: (body: {
    name: string;
    baseUrl: string;
    apiKey?: string | null;
    modelsUrl?: string | null;
    headers?: Record<string, string> | null;
    reasoningEnabled?: boolean;
    reasoningEffort?: string | null;
  }) => request<{ id: string }>("/providers", { method: "POST", body: JSON.stringify(body) }),
  updateProvider: (id: string, body: Record<string, unknown>) =>
    request<{ ok: boolean; providers: ProviderSummary[] }>(`/providers/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteProvider: (id: string) => request<{ ok: boolean }>(`/providers/${id}`, { method: "DELETE" }),
  models: (providerId: string, refresh = false) =>
    request<{ models: ModelInfo[] }>(`/providers/${providerId}/models${refresh ? "?refresh=1" : ""}`),
  refreshModels: (providerId: string) =>
    request<{ models: ModelInfo[] }>(`/providers/${providerId}/models/refresh`, { method: "POST" }),
  addModel: (
    providerId: string,
    body: { modelId: string; name?: string | null; contextWindow: number; maxOutput: number; vision: boolean },
  ) => request<{ models: ModelInfo[] }>(`/providers/${providerId}/models`, { method: "POST", body: JSON.stringify(body) }),
  deleteModel: (providerId: string, modelId: string) =>
    request<{ models: ModelInfo[] }>(`/providers/${providerId}/models?modelId=${encodeURIComponent(modelId)}`, { method: "DELETE" }),
  overrideModel: (
    providerId: string,
    body: { modelId: string; contextWindow?: number | null; maxOutput?: number | null; vision?: boolean | null },
  ) => request<{ models: ModelInfo[] }>(`/providers/${providerId}/models/override`, { method: "POST", body: JSON.stringify(body) }),
  providerConfig: (id: string) =>
    request<{ id: string; name: string; baseUrl: string; hasKey: boolean; modelsUrl: string | null; kind: string }>(`/providers/${id}/config`),

  settings: () => request<SettingsResponse>("/settings"),
  acp: () => request<AcpOverview>("/acp"),
  saveAcpAgent: (agent: string) =>
    request<AcpOverview>("/acp", { method: "PUT", body: JSON.stringify({ agent }) }),
  syncAcp: () => request<AcpOverview>("/acp/sync", { method: "POST" }),
  saveSettings: (body: Record<string, unknown>) =>
    request<{ settings: SettingsResponse["settings"]; search?: SearchConfigView }>("/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  voice: () => request<VoiceResponse>("/voice"),
  refreshVoiceCatalog: () => request<VoiceResponse>("/voice?catalog=refresh"),
  installVoice: () =>
    request<{ started: boolean; alreadyRunning: boolean }>("/voice/install", { method: "POST" }),
  uninstallVoice: () => request<VoiceResponse>("/voice/uninstall", { method: "POST" }),
  startVoiceServer: () => request<{ server: VoiceStatus["server"] }>("/voice/start", { method: "POST" }),
  stopVoiceServer: () => request<{ status: VoiceStatus }>("/voice/stop", { method: "POST" }),
  restartVoiceServer: () => request<{ server: VoiceStatus["server"] }>("/voice/restart", { method: "POST" }),
  saveVoiceSettings: (patch: Partial<VoiceSettings>) =>
    request<{ settings: VoiceSettings; status: VoiceStatus }>("/voice/settings", {
      method: "PUT",
      body: JSON.stringify(patch),
    }),
  downloadVoice: (voice: string) =>
    request<{ voice: DownloadedVoice; voices: DownloadedVoice[]; view: VoiceResponse }>("/voice/voices/download", {
      method: "POST",
      body: JSON.stringify({ voice }),
    }),
  deleteVoice: (id: string) =>
    request<{ deleted: boolean; voices: DownloadedVoice[]; settings: VoiceSettings }>(
      `/voice/voices/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  previewVoice: (body: { text?: string; voice?: string }) =>
    request<SpeechClip>("/voice/preview", { method: "POST", body: JSON.stringify(body) }),

  dirs: (path?: string) => request<DirListing>(`/fs/list${path ? `?path=${encodeURIComponent(path)}` : ""}`),
  mkdir: (path: string, name: string) => request<{ ok: boolean; path: string }>("/fs/mkdir", { method: "POST", body: JSON.stringify({ path, name }) }),
  setDefaultWorkspace: (path: string) => request<{ ok: boolean; defaultWorkspace: string }>("/fs/default", { method: "POST", body: JSON.stringify({ path }) }),

  upload: async (sessionId: string, files: File[]): Promise<{ attachments: Attachment[]; directory: string }> => {
    const form = new FormData();
    for (const file of files) {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      form.append("files", file, rel);
    }
    const res = await fetch(`${BASE}/uploads?session=${encodeURIComponent(sessionId)}`, { method: "POST", body: form });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error ?? "Upload failed");
    return data;
  },

  connectors: () => request<ConnectorsResponse>("/connectors"),
  saveConnectorSettings: (body: { apiKey?: string; userId?: string; subAgentAccess?: boolean }) =>
    request<ConnectorsResponse>("/connectors/settings", { method: "PUT", body: JSON.stringify(body) }),
  refreshConnectors: () => request<ConnectorsResponse>("/connectors/refresh", { method: "POST" }),
  connectorAuth: (slug: string) =>
    request<ConnectorAuthResponse>(`/connectors/${encodeURIComponent(slug)}/auth`),
  connectConnector: async (slug: string, credentials?: Record<string, string>) => {
    const res = await fetch(`${BASE}/connectors/${encodeURIComponent(slug)}/connect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credentials: credentials ?? undefined }),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok && res.status !== 409) {
      throw new Error(data?.error ?? `${res.status} ${res.statusText}`);
    }
    return data as ConnectorConnectResponse;
  },
  connectorStatus: (slug: string) =>
    request<ConnectorStatusResponse>(`/connectors/${encodeURIComponent(slug)}/status`),
  disconnectConnector: (slug: string) =>
    request<ConnectorStatusResponse>(`/connectors/${encodeURIComponent(slug)}/disconnect`, { method: "POST" }),
  mcp: () => request<McpResponse>("/mcp"),
  createMcpServer: (body: {
    kind: "remote" | "local";
    name: string;
    description: string;
    url?: string;
    authType?: "no_auth" | "oauth";
    mcpConfig?: unknown;
  }) => request<McpConnectResult>("/mcp", { method: "POST", body: JSON.stringify(body) }),
  updateMcpServer: (
    id: string,
    body: {
      name?: string;
      description?: string;
      url?: string;
      authType?: "no_auth" | "oauth";
      mcpConfig?: unknown;
      enabled?: boolean;
      allowSubAgents?: boolean;
    },
  ) => request<{ server: McpServer }>(`/mcp/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteMcpServer: (id: string) =>
    request<{ deleted: boolean }>(`/mcp/${encodeURIComponent(id)}`, { method: "DELETE" }),
  connectMcpServer: (id: string) =>
    request<McpConnectResult>(`/mcp/${encodeURIComponent(id)}/connect`, { method: "POST" }),
  disconnectMcpServer: (id: string) =>
    request<{ server: McpServer }>(`/mcp/${encodeURIComponent(id)}/disconnect`, { method: "POST" }),
  refreshMcpServer: (id: string) =>
    request<{ server: McpServer }>(`/mcp/${encodeURIComponent(id)}/refresh`, { method: "POST" }),
  mcpStatus: (id: string) =>
    request<{
      id: string;
      status: string;
      statusMessage: string | null;
      connected: boolean;
      toolCount: number;
      enabledToolCount: number;
    }>(`/mcp/${encodeURIComponent(id)}/status`),
  setMcpToolEnabled: (id: string, tool: string, enabled: boolean) =>
    request<{ tool: McpTool; server: McpServer }>(
      `/mcp/${encodeURIComponent(id)}/tools/${encodeURIComponent(tool)}`,
      { method: "PATCH", body: JSON.stringify({ enabled }) },
    ),
  saveMcpSettings: (body: { subAgentAccess: boolean }) =>
    request<{ settings: { subAgentAccess: boolean; updatedAt: number } }>("/mcp/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  updateConnector: (slug: string, body: { allowSubAgents?: boolean; enabled?: boolean }) =>
    request<{ slug: string; config: { allowSubAgents: boolean; enabled: boolean } }>(
      `/connectors/${encodeURIComponent(slug)}`,
      { method: "PATCH", body: JSON.stringify(body) },
    ),

  memory: () => request<MemoryResponse>("/memory"),
  memoryFile: (id: string) => request<MemoryDetail>(`/memory/${encodeURIComponent(id)}`),
  createMemory: (body: {
    filename: string;
    description: string;
    content: string;
    sendWithFirstRequest: boolean;
  }) => request<MemoryResponse & { memory: MemoryFile }>("/memory", { method: "POST", body: JSON.stringify(body) }),
  updateMemory: (
    id: string,
    body: { filename?: string; description?: string; content?: string; sendWithFirstRequest?: boolean },
  ) =>
    request<MemoryResponse & { memory: MemoryFile }>(`/memory/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteMemory: (id: string) =>
    request<MemoryResponse & { deleted: boolean }>(`/memory/${encodeURIComponent(id)}`, { method: "DELETE" }),

  memoryAgentStatus: (sessionId: string) =>
    request<MemoryAgentStatus>(`/memory/agent/status?session=${encodeURIComponent(sessionId)}`),
  memoryAgentRunSnapshot: (runId: string) => request<Snapshot>(`/memory/agent/runs/${encodeURIComponent(runId)}`),
  runMemoryAgent: (sessionId: string) =>
    request<{ run: SessionMeta | null; status: MemoryAgentStatus }>("/memory/agent/run", {
      method: "POST",
      body: JSON.stringify({ session: sessionId }),
    }),
  abortMemoryAgentRun: (runId: string) =>
    request<{ ok: boolean }>(`/memory/agent/runs/${encodeURIComponent(runId)}/abort`, { method: "POST" }),

  knowledge: () => request<KnowledgeResponse>("/knowledge"),
  createKnowledge: (body: { name: string; useWhen: string; items: KnowledgeItem[] }) =>
    request<KnowledgeResponse>("/knowledge", { method: "POST", body: JSON.stringify(body) }),
  updateKnowledge: (id: string, body: { name?: string; useWhen?: string; items?: KnowledgeItem[] }) =>
    request<KnowledgeResponse & { entry: KnowledgeRecord }>(`/knowledge/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteKnowledge: (id: string) =>
    request<KnowledgeResponse & { deleted: boolean }>(`/knowledge/${encodeURIComponent(id)}`, { method: "DELETE" }),
  knowledgeFile: (id: string, file: string) =>
    request<KnowledgeFileDetail>(`/knowledge/${encodeURIComponent(id)}/file?file=${encodeURIComponent(file)}`),

  channels: () => request<ChannelsResponse>("/channels"),
  createChannel: (body: ChannelDraft) =>
    request<{ channel: ChannelView; error: string | null }>("/channels", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateChannel: (id: string, body: Partial<ChannelDraft>) =>
    request<{ channel: ChannelView }>(`/channels/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteChannel: (id: string) => request<{ ok: boolean }>(`/channels/${id}`, { method: "DELETE" }),
  connectChannel: (id: string) =>
    request<{ channel: ChannelView }>(`/channels/${id}/connect`, { method: "POST" }),
  disconnectChannel: (id: string) =>
    request<{ channel: ChannelView }>(`/channels/${id}/disconnect`, { method: "POST" }),
  testChannel: (id: string) => request<{ ok: boolean }>(`/channels/${id}/test`, { method: "POST" }),

  automations: () => request<AutomationsResponse>("/automations"),
  automation: (id: string) =>
    request<{ schedule: Automation; runs: AutomationRun[] }>(`/automations/${encodeURIComponent(id)}`),
  createAutomation: (body: AutomationDraft) =>
    request<{ schedule: Automation }>("/automations", { method: "POST", body: JSON.stringify(body) }),
  updateAutomation: (id: string, body: AutomationDraft) =>
    request<{ schedule: Automation }>(`/automations/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteAutomation: (id: string) =>
    request<{ ok: boolean }>(`/automations/${encodeURIComponent(id)}`, { method: "DELETE" }),
  enableAutomation: (id: string) =>
    request<{ schedule: Automation }>(`/automations/${encodeURIComponent(id)}/enable`, { method: "POST" }),
  disableAutomation: (id: string) =>
    request<{ schedule: Automation }>(`/automations/${encodeURIComponent(id)}/disable`, { method: "POST" }),
  runAutomation: (id: string) =>
    request<{ run: AutomationRun }>(`/automations/${encodeURIComponent(id)}/run`, { method: "POST" }),
  stopAutomation: (id: string) =>
    request<{ ok: boolean; stopped: boolean }>(`/automations/${encodeURIComponent(id)}/stop`, { method: "POST" }),
  duplicateAutomation: (id: string) =>
    request<{ schedule: Automation }>(`/automations/${encodeURIComponent(id)}/duplicate`, { method: "POST" }),
  rotateAutomationSecret: (id: string) =>
    request<{ schedule: Automation }>(`/automations/${encodeURIComponent(id)}/rotate-secret`, { method: "POST" }),
  testAutomation: (id: string) =>
    request<{ run: AutomationRun }>(`/automations/${encodeURIComponent(id)}/test`, { method: "POST" }),
  automationRuns: (id: string, limit = 50) =>
    request<{ runs: AutomationRun[] }>(`/automations/${encodeURIComponent(id)}/runs?limit=${limit}`),
  previewAutomation: (trigger: AutomationDraft["trigger"], count = 5) =>
    request<{ nextRuns: number[] }>("/automations/preview", {
      method: "POST",
      body: JSON.stringify({ trigger, count }),
    }),
};

export function attachedFileUrl(sessionId: string, fileId: string, mode: "raw" | "download" = "raw"): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(fileId)}/${mode}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatTokens(n: number): string {
  if (!n) return "0";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(2)}m`;
}

export function formatPrice(perMillion: number | null | undefined): string {
  if (perMillion === null || perMillion === undefined) return "—";
  if (perMillion === 0) return "free";
  if (perMillion < 0.01) return `$${perMillion.toFixed(4)}`;
  return `$${perMillion.toFixed(2)}`;
}
