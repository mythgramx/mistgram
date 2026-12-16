/** Model Context Protocol client types, shared by the transports, store, manager and tools. */

export type McpServerKind = "remote" | "local";
export type McpAuthType = "no_auth" | "oauth";
export type McpStatus = "disconnected" | "connecting" | "connected" | "error" | "needs_auth";

export interface McpServerRecord {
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
}

export interface McpToolRecord {
  serverId: string;
  /** Tool name as published by the MCP server. */
  name: string;
  /** Name sent to the model: `[A-Za-z0-9_-]{1,64}`, unique across every server. */
  exposedName: string;
  title: string | null;
  description: string;
  inputSchema: Record<string, unknown>;
  enabled: boolean;
  updatedAt: number;
}

export interface McpServerView extends McpServerRecord {
  tools: McpToolRecord[];
  enabledToolCount: number;
}

export interface McpSettings {
  subAgentAccess: boolean;
  updatedAt: number;
}

export interface McpOAuthRecord {
  serverId: string;
  authorizationServer: string | null;
  authorizationEndpoint: string | null;
  tokenEndpoint: string | null;
  registrationEndpoint: string | null;
  clientId: string | null;
  clientSecret: string | null;
  scope: string | null;
  resource: string | null;
  accessToken: string | null;
  refreshToken: string | null;
  tokenType: string | null;
  expiresAt: number | null;
  updatedAt: number;
}

/** JSON-RPC 2.0 envelope used by every MCP transport. */
export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export interface JsonRpcErrorBody {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: JsonRpcErrorBody;
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

/** A tool definition returned by `tools/list`. */
export interface McpToolInfo {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export interface McpContentPart {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  uri?: string;
  name?: string;
  description?: string;
  resource?: {
    uri?: string;
    mimeType?: string;
    text?: string;
    blob?: string;
  };
  [key: string]: unknown;
}

export interface McpToolResult {
  content?: McpContentPart[];
  structuredContent?: unknown;
  isError?: boolean;
}

export interface McpInitializeResult {
  protocolVersion: string;
  capabilities?: Record<string, unknown>;
  serverInfo?: { name?: string; title?: string; version?: string };
  instructions?: string;
}

export interface McpTransportOptions {
  /** Invoked for every server notification. */
  onNotification?: (method: string, params: unknown) => void;
  /** Invoked once when the transport dies unexpectedly. */
  onClose?: (reason: string) => void;
}

export interface McpRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Transport-agnostic JSON-RPC channel to one MCP server. */
export interface McpTransport {
  readonly kind: "stdio" | "http" | "sse";
  request<T = unknown>(method: string, params?: unknown, options?: McpRequestOptions): Promise<T>;
  notify(method: string, params?: unknown): Promise<void>;
  close(): Promise<void>;
}

export interface LocalMcpConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string | null;
  /** The JSON text the user pasted, kept so the edit dialog can show it unchanged. */
  raw: string;
}

export class McpAuthError extends Error {
  readonly status: number;
  readonly wwwAuthenticate: string | null;

  constructor(message: string, status = 401, wwwAuthenticate: string | null = null) {
    super(message);
    this.name = "McpAuthError";
    this.status = status;
    this.wwwAuthenticate = wwwAuthenticate;
  }
}

export class McpSessionExpiredError extends Error {
  constructor(message = "The MCP session expired.") {
    super(message);
    this.name = "McpSessionExpiredError";
  }
}

export class McpProtocolError extends Error {
  readonly code: number | null;

  constructor(message: string, code: number | null = null) {
    super(message);
    this.name = "McpProtocolError";
    this.code = code;
  }
}
