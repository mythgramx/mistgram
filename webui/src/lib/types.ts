export type SessionStatus = "idle" | "running" | "waiting" | "error" | "interrupted" | "aborted";

export interface Attachment {
  id: string;
  name: string;
  path: string;
  size: number;
  mime?: string | null;
  isDirectory?: boolean;
}

export interface QueuedPrompt {
  id: string;
  text: string;
  attachments: Attachment[];
  createdAt: number;
}

export interface AttachedFile {
  id: string;
  sessionId: string;
  path: string;
  name: string;
  size: number;
  mime: string;
  createdAt: number;
}

export type AttachedPreviewKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "html"
  | "markdown"
  | "csv"
  | "excel"
  | "text"
  | "code"
  | "zip"
  | "pptx"
  | "unsupported";

export interface AttachedSheet {
  name: string;
  rows: string[][];
}

export interface AttachedZipEntry {
  name: string;
  size: number;
  directory: boolean;
}

export interface AttachedSlide {
  number: number;
  texts: string[];
}

export interface AttachedPreview {
  file: AttachedFile;
  kind: AttachedPreviewKind;
  mime: string;
  raw: boolean;
  language?: string;
  content?: string;
  sheets?: AttachedSheet[];
  entries?: AttachedZipEntry[];
  slides?: AttachedSlide[];
  note?: string;
}

export type UserInputKind = "form" | "questions" | "plan";
export type UserInputStatus = "pending" | "submitted" | "rejected" | "skipped" | "timeout" | "cancelled";

export interface UserInputItem {
  request: string;
  placeholder: string;
}

export interface UserInputQuestion {
  question: string;
  context: string;
  options: string[];
}

export interface UserInputValue {
  index: number;
  request: string;
  value: string;
  rejected?: boolean;
}

export interface UserInputAnswer {
  index: number;
  question: string;
  answer: string;
  skipped?: boolean;
}

export interface UserInputState {
  requestId: string;
  toolCallId: string;
  kind: UserInputKind;
  status: UserInputStatus;
  createdAt: number;
  items?: UserInputItem[];
  questions?: UserInputQuestion[];
  /** Plan text for a plan-review request. */
  plan?: string;
  values?: UserInputValue[];
  answers?: UserInputAnswer[];
}

export interface ConnectorConnectState {
  slug: string;
  name: string;
  logo?: string | null;
  appUrl?: string | null;
  url?: string | null;
  status: "pending" | "connected" | "failed" | "timeout" | "needs_auth";
  connectedAccountId?: string | null;
  message?: string;
}

export interface ToolCallView {
  id: string;
  name: string;
  args: string;
  status: "running" | "done" | "error";
  output?: string;
  durationMs?: number;
  subAgentRunId?: string;
  subAgentName?: string;
  acpRunId?: string;
  acpAgentName?: string;
  acpAgentLogo?: string | null;
  attachedFiles?: AttachedFile[];
  userInput?: UserInputState;
  connector?: ConnectorConnectState;
  mcp?: McpConnectState;
}

/** One playable audio clip attached to a turn. */
export interface SpeechClip {
  id: string;
  mode: "tool" | "reply";
  url: string;
  path: string | null;
  text: string;
  voice: string;
  durationMs: number;
  sizeBytes: number;
  autoPlay?: boolean;
  toolCallId?: string;
}

export interface MessageView {
  id: string;
  role: "user" | "assistant";
  text: string;
  reasoning?: string;
  reasoningStartedAt?: number;
  reasoningEndedAt?: number;
  done: boolean;
  aborted?: boolean;
  createdAt: number;
  endedAt?: number;
  attachments?: Attachment[];
  toolCalls?: ToolCallView[];
  /** Set on a user-role message another team agent sent. */
  fromAgentId?: string;
  fromName?: string;
  error?: string;
  superseded?: boolean;
  /** Audio generated during this turn, played and shown after the answer. */
  speech?: SpeechClip[];
}

export interface ContextLast {
  action: "compaction" | "sliding";
  beforeTokens: number;
  afterTokens: number;
  window?: number;
  at: number;
  runId?: string;
}

export interface SessionMeta {
  id: string;
  title: string;
  workspace: string;
  status: SessionStatus;
  providerId: string | null;
  modelId: string | null;
  customAgent: string | null;
  /** Set when this chat is a multi-agent team chat. */
  teamId?: string | null;
  /** Set when an automation started this chat. */
  scheduleId?: string | null;
  contextWindow: number | null;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  lastSeq: number;
  persistedSeq: number;
  usage: { prompt: number; completion: number; total: number };
  contextTokens?: number;
  contextBeforeTokens?: number;
  contextBusy?: boolean;
  contextAction?: "compaction" | "sliding" | null;
  contextLast?: ContextLast | null;
  running: boolean;
  queued: number;
  queuedMessages: QueuedPrompt[];
  attachedFiles?: AttachedFile[];
}

export interface Snapshot {
  session: SessionMeta;
  messages: MessageView[];
  lastSeq: number;
  persistedSeq: number;
}

export interface SessionSummary {
  id: string;
  title: string;
  workspace: string;
  status: SessionStatus;
  providerId: string | null;
  modelId: string | null;
  customAgent: string | null;
  teamId?: string | null;
  scheduleId?: string | null;
  channelId?: string | null;
  createdAt: number;
  updatedAt: number;
  totalTokens: number;
  contextWindow: number | null;
  archived: boolean;
}

export interface SearchResult {
  sessionId: string;
  title: string;
  messageId: string | null;
  role: "user" | "assistant" | "tool";
  snippet: string;
  ts: number;
  seq: number;
}

export interface ExportPayload {
  version: number;
  exportedAt: number;
  session: {
    title: string;
    workspace: string;
    providerId: string | null;
    modelId: string | null;
    customAgent?: string | null;
    contextWindow: number | null;
    archived: boolean;
    createdAt: number;
    updatedAt: number;
    usage: { prompt: number; completion: number; total: number };
  };
  events: { seq: number; type: string; data: unknown; ts: number }[];
}

export interface ProviderSummary {
  id: string;
  name: string;
  baseUrl: string;
  kind: string;
  requiresKey: boolean;
  isCustom: boolean;
  enabled: boolean;
  hasKey: boolean;
  docsUrl?: string;
  description?: string;
  local?: boolean;
  headers: Record<string, string> | null;
  reasoningEnabled: boolean;
  reasoningEffort: string | null;
  modelCount: number;
  modelsFetchedAt: number | null;
}

export interface ModelInfo {
  id: string;
  name: string;
  contextWindow: number | null;
  maxOutput?: number | null;
  inputPrice?: number | null;
  outputPrice?: number | null;
  vision: boolean | null;
  reasoning?: boolean | null;
  tools?: boolean | null;
  source?: string;
}

export type ContextMethod = "off" | "sliding" | "compaction";

export interface ContextSettings {
  method: ContextMethod;
  compactThreshold: number;
  slidingThreshold: number;
  slidingRemovePercent: number;
  subagents: boolean;
}

export interface ContextRunSummary {
  id: string;
  sessionId: string | null;
  parentKind: "chat" | "subagent" | string;
  parentId: string | null;
  method: string;
  status: string;
  providerId: string | null;
  modelId: string | null;
  contextWindow: number | null;
  inputTokens: number;
  summaryTokens: number;
  messagesBefore: number;
  messagesAfter: number;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export type SearchProvider = "duckduckgo" | "tavily" | "exa" | "serpapi";
export type ScrapeProvider = "builtin" | "firecrawl";

export interface SearchKeyState {
  set: boolean;
  preview: string | null;
  source: "stored" | "env" | null;
  envVar: string | null;
}

export interface SearchConfigView {
  provider: SearchProvider;
  scrapeProvider: ScrapeProvider;
  keys: Record<"tavily" | "exa" | "serpapi" | "firecrawl" | "github", SearchKeyState>;
}

export interface Settings {
  default_provider: string | null;
  default_model: string | null;
  default_workspace: string | null;
  reasoning_effort: string | null;
  temperature: number | null;
  pinned_sessions: string[];
  context_method?: ContextMethod;
  context_compact_threshold?: number;
  context_sliding_threshold?: number;
  context_sliding_remove_percent?: number;
  context_subagents?: boolean;
  memory_enabled?: boolean;
  memory_subagents?: boolean;
  memory_agent_enabled?: boolean;
  memory_agent_interval_minutes?: number;
  generative_ui?: boolean;
  search_provider?: SearchProvider;
  scrape_provider?: ScrapeProvider;
}

export interface SettingsResponse {
  settings: Settings;
  context?: ContextSettings;
  generativeUi?: { enabled: boolean };
  memoryAgent?: MemoryAgentSettingsView;
  search?: SearchConfigView;
  datadir: string;
  defaultWorkspace: string;
  platform: string;
  providers: { id: string; name: string; baseUrl: string; docsUrl?: string; modelCount: number; hasKey: boolean; isCustom: boolean }[];
}

export interface DirEntry {
  name: string;
  path: string;
}

export interface DirListing {
  path: string;
  parent: string | null;
  dirs: DirEntry[];
  home: string;
  root: string;
  defaultWorkspace: string;
}

export interface Skill {
  name: string;
  description: string;
  /** Absolute path to the skill's SKILL.md. */
  path: string;
  directory: string;
  skillFile: string;
  external: boolean;
}

export interface SkillsResponse {
  skills: Skill[];
  skillsDir: string;
  skillsFile: string;
  count: number;
  directoryExists: boolean;
  registryExists: boolean;
  registryValid: boolean;
  repaired: boolean;
}

export interface SkillDetail {
  skill: Skill;
  content: string;
}

export interface SkillsImportResult {
  imported: number;
  skipped: number;
  errors: string[];
  skills: Skill[];
}

export const ARTIFACT_TYPES = [
  "markdown",
  "code_file",
  "text",
  "html",
  "csv",
  "json",
  "docs",
  "design",
  "slides",
] as const;

export type ArtifactType = (typeof ARTIFACT_TYPES)[number];

export interface Artifact {
  id: string;
  title: string;
  description: string;
  type: ArtifactType;
  file: string;
  filename: string;
  size: number;
  createdAt: number;
  updatedAt: number;
}

export interface ArtifactsResponse {
  artifacts: Artifact[];
  artifactsDir: string;
  artifactsFile: string;
  count: number;
}

export interface Slide {
  id: string;
  number: number;
  title: string;
  file: string;
  filename: string;
  size: number;
  createdAt: number;
}

export interface SlideProject {
  id: string;
  name: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  slides: Slide[];
}

export interface SlidesResponse {
  projects: SlideProject[];
  slidesDir: string;
  slidesFile: string;
  count: number;
}

export interface Design {
  id: string;
  name: string;
  description: string;
  file: string;
  filename: string;
  size: number;
  sourcePath: string;
  createdAt: number;
  updatedAt: number;
}

export interface DesignsResponse {
  designs: Design[];
  designsDir: string;
  designsFile: string;
  count: number;
}

export interface WorkspaceEntry {
  name: string;
  path: string;
  type: "file" | "directory";
  size: number;
}

export interface WorkspaceListing {
  path: string;
  root: string;
  parent: string | null;
  entries: WorkspaceEntry[];
}

export interface WorkspaceFile {
  path: string;
  name: string;
  binary: boolean;
  size: number;
  truncated?: boolean;
  content: string;
}

export type SlideDownloadFormat = "png" | "jpg" | "pptx";

export interface SubAgent {
  name: string;
  description: string;
  tools: string[];
  systemPromptPath: string;
  systemPromptFile: string;
  directory: string;
  createdAt: number;
  updatedAt: number;
}

export interface SubAgentsResponse {
  subAgents: SubAgent[];
  dir: string;
  registryFile: string;
  count: number;
}

export interface SubAgentDetail {
  subAgent: SubAgent;
  systemPrompt: string;
}

export interface SubAgentToolInfo {
  name: string;
  description: string;
}

export type AcpAgentStatus = "connected" | "disconnected" | "error";

export interface AcpAgent {
  id: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string | null;
  website: string | null;
  logoUrl: string | null;
  description: string | null;
  presetId: string | null;
  status: AcpAgentStatus;
  statusMessage: string | null;
  agentVersion: string | null;
  protocolVersion: number | null;
  createdAt: number;
  updatedAt: number;
  connected: boolean;
  runningRuns: number;
}

export interface AcpPreset {
  id: string;
  name: string;
  description: string;
  command: string;
  args: string[];
  website: string;
  logoUrl: string;
  requirement: string;
}

/** What the Settings form posts; the server accepts args/env as text or arrays. */
export interface AcpAgentDraft {
  name: string;
  command: string;
  args?: string | string[];
  env?: string | Record<string, string>;
  cwd?: string | null;
  website?: string | null;
  logoUrl?: string | null;
  description?: string | null;
}

export interface AcpAgentsResponse {
  agents: AcpAgent[];
  presets: AcpPreset[];
  counts: { total: number; connected: number; presets: number };
  storeFile: string;
}

export interface AcpRunSummary {
  id: string;
  agentId: string;
  agent: string;
  sessionId: string | null;
  task: string;
  status: string;
  background: boolean;
  outputPath: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SubAgentRunSummary {
  id: string;
  subAgent: string;
  sessionId: string | null;
  task: string;
  status: string;
  background: boolean;
  outputPath: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CustomAgent {
  name: string;
  description: string;
  tools: string[];
  systemPromptPath: string;
  systemPromptFile: string;
  directory: string;
  createdAt: number;
  updatedAt: number;
}

export interface CustomAgentsResponse {
  customAgents: CustomAgent[];
  dir: string;
  registryFile: string;
  count: number;
}

export interface CustomAgentDetail {
  customAgent: CustomAgent;
  systemPrompt: string;
}

export interface CustomAgentToolInfo {
  name: string;
  description: string;
}

export interface ConnectorCategory {
  id: string;
  name: string;
}

export interface Connector {
  slug: string;
  name: string;
  description: string;
  logo: string | null;
  appUrl: string | null;
  categories: ConnectorCategory[];
  toolsCount: number;
  authSchemes: string[];
  managedAuth: boolean;
  authScheme: string | null;
  connected: boolean;
  connectedAccountId: string | null;
  status: string | null;
  allowSubAgents: boolean;
  enabled: boolean;
}

export interface ConnectorsResponse {
  configured: boolean;
  apiKeySet: boolean;
  apiKeyPreview: string | null;
  userId: string;
  subAgentAccess: boolean;
  storeFile: string;
  connectors: Connector[];
  total: number;
  connectedCount: number;
  fetchedAt: number | null;
  stale: boolean;
  error: string | null;
}

export interface ConnectorAuthField {
  name: string;
  label: string;
  type: string;
  required: boolean;
  description: string;
  default: string | null;
  secret: boolean;
}

export interface ConnectorAuthResponse {
  connector: { slug: string; name: string; logo: string | null; appUrl: string | null };
  managed: boolean;
  authScheme: string | null;
  fields: ConnectorAuthField[];
  hintUrl: string | null;
}

export interface ConnectorConnectResponse {
  connector: { slug: string; name: string; logo: string | null; appUrl: string | null };
  url?: string;
  connectedAccountId?: string | null;
  error?: string;
  requiresCredentials?: boolean;
  authScheme?: string | null;
  fields?: ConnectorAuthField[];
  hintUrl?: string | null;
}

export interface ConnectorStatusResponse {
  slug: string;
  connected: boolean;
  status: string | null;
  connectedAccountId: string | null;
}

// ---- MCP -----------------------------------------------------------------

export type McpServerKind = "remote" | "local";
export type McpAuthType = "no_auth" | "oauth";
export type McpStatus = "disconnected" | "connecting" | "connected" | "error" | "needs_auth";

export interface McpTool {
  serverId: string;
  name: string;
  exposedName: string;
  title: string | null;
  description: string;
  inputSchema: Record<string, unknown>;
  enabled: boolean;
  updatedAt: number;
}

export interface McpServer {
  id: string;
  name: string;
  description: string;
  kind: McpServerKind;
  url: string | null;
  authType: McpAuthType | null;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  cwd: string | null;
  configJson: string | null;
  enabled: boolean;
  allowSubAgents: boolean;
  status: McpStatus;
  statusMessage: string | null;
  serverName: string | null;
  serverVersion: string | null;
  protocolVersion: string | null;
  instructions: string | null;
  logoUrl: string | null;
  toolCount: number;
  createdAt: number;
  updatedAt: number;
  connectedAt: number | null;
  tools: McpTool[];
  enabledToolCount: number;
}

export interface McpResponse {
  servers: McpServer[];
  settings: { subAgentAccess: boolean; updatedAt: number };
  counts: {
    total: number;
    connected: number;
    remote: number;
    local: number;
    tools: number;
    enabledTools: number;
  };
  storeFile: string;
}

export interface McpConnectResult {
  server: McpServer | null;
  connected: boolean;
  needsAuth: boolean;
  authUrl: string | null;
  error: string | null;
}

export interface McpConnectState {
  id: string;
  name: string;
  kind: McpServerKind;
  logo?: string | null;
  url?: string | null;
  status: "pending" | "connected" | "failed" | "timeout" | "needs_auth";
  message?: string;
}

export interface AcpAgentChoice {
  name: string;
  description: string;
  custom: boolean;
}

export interface AcpOverview {
  command: string;
  editorConfigJson: string;
  configFile: string;
  config: {
    root: string;
    dataDir: string;
    workspace: string;
    agent: string | null;
    providerId: string | null;
    modelId: string | null;
    updatedAt: number;
  } | null;
  root: string;
  dataDir: string;
  workspace: string;
  agents: AcpAgentChoice[];
  selectedAgent: string;
  provider: { id: string; name: string; hasKey: boolean } | null;
  model: { id: string; name: string; contextWindow: number | null } | null;
  ready: boolean;
  issue: string | null;
}

export interface MemoryFile {
  id: string;
  name: string;
  filename: string;
  description: string;
  file: string;
  sendWithFirstRequest: boolean;
  builtin: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface MemorySettingsView {
  enabled: boolean;
  subagents: boolean;
}

export interface MemoryResponse {
  files: MemoryFile[];
  settings: MemorySettingsView;
  dir: string;
  registryFile: string;
  count: number;
}

export interface MemoryDetail {
  memory: MemoryFile;
  content: string;
}

export interface MemoryAgentSettingsView {
  enabled: boolean;
  intervalMinutes: number;
}

export type MemoryAgentTrigger = "timer" | "manual";

export interface MemoryAgentRunSummary {
  id: string;
  sessionId: string | null;
  trigger: MemoryAgentTrigger;
  status: string;
  providerId: string | null;
  modelId: string | null;
  contextWindow: number | null;
  intervalMinutes: number | null;
  inputMessages: number;
  report: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryAgentFileSummary {
  filename: string;
  description: string;
  size: number;
  updatedAt: number;
}

export interface MemoryAgentStatus {
  enabled: boolean;
  intervalMinutes: number;
  armed: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastUserInputAt: number | null;
  running: boolean;
  runId: string | null;
  providerId: string | null;
  modelId: string | null;
  memoryDir: string;
  files: MemoryAgentFileSummary[];
  runs: MemoryAgentRunSummary[];
}

export type KnowledgeItemKind = "upload" | "docs" | "curl" | "text";

export interface KnowledgeItem {
  kind: KnowledgeItemKind;
  /** upload: absolute file or folder path. */
  path?: string;
  /** docs: page URL. */
  url?: string;
  /** curl: the command to run. */
  command?: string;
  /** text: optional file name and the note content. */
  name?: string;
  content?: string;
}

export interface KnowledgeFileEntry {
  name: string;
  file: string;
  size: number;
  kind: KnowledgeItemKind | "file";
}

export interface KnowledgeRecord {
  id: string;
  name: string;
  slug: string;
  useWhen: string;
  dir: string;
  filesDir: string;
  files: KnowledgeFileEntry[];
  createdAt: number;
  updatedAt: number;
}

export interface KnowledgeResponse {
  knowledge: KnowledgeRecord[];
  dir: string;
  registryFile: string;
  count: number;
  entry?: KnowledgeRecord;
}

export interface KnowledgeFileDetail {
  knowledge: KnowledgeRecord;
  file: string;
  content: string;
}

// ---- multi-agent teams ---------------------------------------------------

export type TeamAgentRole = "leader" | "member";
/** A CEO chat adds the CEO above the team roles. */
export type TeamChatAgentRole = TeamAgentRole | "ceo";
export type TeamAgentStatus = "idle" | "running" | "error" | "aborted" | "interrupted";

export interface TeamAgent {
  id: string;
  teamId: string;
  role: TeamAgentRole;
  name: string;
  description: string;
  systemPrompt: string;
  logo: string | null;
  position: number;
  createdAt: number;
  updatedAt: number;
}

export interface Team {
  id: string;
  name: string;
  description: string;
  logo: string | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  agents: TeamAgent[];
  leader: TeamAgent | null;
  members: TeamAgent[];
}

export interface TeamsResponse {
  teams: Team[];
  dir: string;
  count: number;
}

export interface TeamAgentSummary {
  agentId: string;
  chatAgentId: string;
  name: string;
  role: TeamChatAgentRole;
  description: string;
  logo: string | null;
  teamId: string | null;
  teamName: string | null;
  teamLogo: string | null;
  status: TeamAgentStatus;
  running: boolean;
  pendingTask: boolean;
  contextTokens: number;
  contextWindow: number | null;
  updatedAt: number;
}

export interface TeamChatInfo {
  id: string;
  teamId: string;
  leaderId: string;
  createdAt: number;
  updatedAt: number;
}

export interface CeoChatInfo {
  id: string;
  ceoId: string;
  createdAt: number;
  updatedAt: number;
}

/** A team chat carries `team`; a CEO chat carries `ceo` and the `teams` it coordinates. */
export interface TeamChatView {
  session: SessionMeta;
  chat: TeamChatInfo | CeoChatInfo;
  agents: TeamAgentSummary[];
  team?: Team | null;
  ceo?: Ceo | null;
  teams?: Team[];
}

export interface Ceo {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  logo: string | null;
  createdAt: number;
  updatedAt: number;
  teams: Team[];
}

export interface CeosResponse {
  ceos: Ceo[];
  count: number;
}

/** Payload used by the CEO create/edit dialog. */
export interface CeoDraft {
  id?: string;
  name: string;
  description: string;
  systemPrompt: string;
  logo: string | null;
  teamIds: string[];
}

/** Payload used by the team create/edit dialog. */
export interface TeamAgentDraft {
  id?: string;
  role: TeamAgentRole;
  name: string;
  description: string;
  systemPrompt: string;
  logo: string | null;
}

// ---- automations ----------------------------------------------------------

export type ScheduleMethod = "normal" | "webhook";
export type ScheduleTriggerKind = "once" | "interval" | "daily" | "weekly" | "monthly" | "cron";
export type ScheduleIntervalUnit = "minutes" | "hours" | "days";
export type WebhookAuthMode = "secret" | "hmac" | "header";
export type WebhookFilterOperator =
  | "exists"
  | "equals"
  | "not_equals"
  | "contains"
  | "starts_with"
  | "matches";
export type AutomationRunStatus = "running" | "success" | "error" | "aborted" | "interrupted" | "skipped";
export type AutomationRunTrigger = "schedule" | "manual" | "webhook" | "test";

export interface ScheduleTrigger {
  kind: ScheduleTriggerKind;
  timezone: string;
  at: string | null;
  every: number | null;
  unit: ScheduleIntervalUnit | null;
  time: string | null;
  weekdays: number[] | null;
  dayOfMonth: number | null;
  expression: string | null;
  startAt: string | null;
  endAt: string | null;
}

export interface ScheduleWebhook {
  secret: string;
  authMode: WebhookAuthMode;
  signatureHeader: string;
  hmacSecret: string;
  headerName: string;
  headerValue: string;
  methods: ("POST" | "GET")[];
  eventHeader: string;
  filter: { path: string; operator: WebhookFilterOperator; value: string } | null;
  cooldownSeconds: number;
  maxRunsPerHour: number;
  idempotencyHeader: string;
  idempotencyWindowSeconds: number;
  appendPayload: boolean;
}

export interface AutomationRun {
  id: string;
  scheduleId: string;
  sessionId: string | null;
  trigger: AutomationRunTrigger;
  status: AutomationRunStatus;
  prompt: string;
  payload: string | null;
  error: string | null;
  idempotencyKey: string | null;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
}

export interface Automation {
  id: string;
  name: string;
  description: string;
  prompt: string;
  method: ScheduleMethod;
  enabled: boolean;
  agent: string | null;
  workspace: string;
  trigger: ScheduleTrigger;
  webhook: ScheduleWebhook | null;
  maxRuntimeMinutes: number;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastStatus: AutomationRunStatus | null;
  lastError: string | null;
  runCount: number;
  createdAt: number;
  updatedAt: number;
  summary: string;
  webhookUrl: string | null;
  activeRun: AutomationRun | null;
  lastRun: AutomationRun | null;
}

export interface AutomationsResponse {
  schedules: Automation[];
  counts: {
    total: number;
    enabled: number;
    paused: number;
    normal: number;
    webhook: number;
    running: number;
  };
  timezone: string;
  timezones: string[];
  defaultWorkspace: string;
  nextRunAt: number | null;
}

export interface AutomationDraft {
  name: string;
  description: string;
  prompt: string;
  method: ScheduleMethod;
  enabled: boolean;
  agent: string | null;
  workspace: string;
  trigger: ScheduleTrigger;
  webhook: ScheduleWebhook | null;
  maxRuntimeMinutes: number;
}

export interface VoiceSettings {
  enabled: boolean;
  autoSpeak: boolean;
  voice: string | null;
  lengthScale: number;
  noiseScale: number;
  noiseWScale: number;
  volume: number;
  sentenceSilence: number;
  speakerId: number | null;
  port: number;
  maxChars: number;
}

export interface VoiceServerState {
  running: boolean;
  port: number | null;
  baseUrl: string | null;
  pid: number | null;
  startedAt: number | null;
  piperVersion: string | null;
  external: boolean;
  error: string | null;
}

export interface VoiceDownloadState {
  voice: string;
  status: "running" | "done" | "error";
  received: number;
  total: number;
  error: string | null;
}

export interface VoiceStatus {
  installed: boolean;
  installing: boolean;
  phase: string;
  progress: number | null;
  piperVersion: string | null;
  python: string | null;
  pythonVersion: string | null;
  mode: "venv" | "target" | null;
  server: VoiceServerState;
  download: VoiceDownloadState | null;
  error: string | null;
  log: string[];
  voicesDir: string;
  audioDir: string;
  envDir: string;
  scriptPath: string;
}

export interface DownloadedVoice {
  id: string;
  sampleRate: number;
  numSpeakers: number;
  speakers: { id: number; name: string }[];
  language: { code: string; nameEnglish: string; nameNative: string };
  sizeBytes: number;
}

export interface VoiceCatalogEntry {
  id: string;
  name: string;
  quality: string;
  numSpeakers: number;
  language: {
    code: string;
    family: string;
    region: string;
    nameEnglish: string;
    nameNative: string;
    countryEnglish: string;
  };
  sizeBytes: number;
  files: { path: string; sizeBytes: number }[];
  aliases: string[];
}

export interface VoiceResponse {
  status: VoiceStatus;
  settings: VoiceSettings;
  voices: DownloadedVoice[];
  catalog: {
    entries: VoiceCatalogEntry[];
    fetchedAt: number | null;
    source: "network" | "cache" | "empty";
    error: string | null;
  };
}

// ---- channels ----------------------------------------------------------

export type ChannelKind = "telegram" | "whatsapp" | "wechat" | "discord" | "slack" | "webchat";
export type ChannelStatus = "disconnected" | "connecting" | "connected" | "error";

export interface ChannelField {
  key: string;
  label: string;
  placeholder?: string;
  help?: string;
  secret?: boolean;
  required?: boolean;
  multiline?: boolean;
  defaultValue?: string;
}

export interface ChannelGuideStep {
  title: string;
  body: string;
  link?: string;
}

export interface ChannelCatalogEntry {
  kind: ChannelKind;
  label: string;
  tagline: string;
  transport: string;
  docs: string;
  fields: ChannelField[];
  guide: ChannelGuideStep[];
}

export interface ChannelView {
  id: string;
  kind: ChannelKind;
  name: string;
  enabled: boolean;
  config: Record<string, unknown>;
  secretFields: string[];
  workspace: string | null;
  agent: string | null;
  providerId: string | null;
  modelId: string | null;
  status: ChannelStatus;
  statusMessage: string | null;
  createdAt: number;
  updatedAt: number;
  conversations: number;
  connected: boolean;
  webhookUrl: string | null;
  webchatUrl: string | null;
}

export interface ChannelsResponse {
  channels: ChannelView[];
  catalog: ChannelCatalogEntry[];
  counts: { total: number; enabled: number; connected: number };
}

export interface ChannelDraft {
  kind: ChannelKind;
  name: string;
  config: Record<string, unknown>;
  workspace?: string | null;
  agent?: string | null;
  providerId?: string | null;
  modelId?: string | null;
  enabled?: boolean;
}
