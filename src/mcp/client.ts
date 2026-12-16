import { HttpTransport } from "./http.ts";
import { CLIENT_INFO, PROTOCOL_VERSION } from "./rpc.ts";
import type {
  McpContentPart,
  McpInitializeResult,
  McpToolInfo,
  McpToolResult,
  McpTransport,
} from "./types.ts";

const INIT_TIMEOUT_MS = 30_000;
const LIST_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 180_000;

/** One initialized MCP session: handshake, tool discovery and tool calls. */
export class McpClient {
  readonly transport: McpTransport;
  info: McpInitializeResult | null = null;

  constructor(transport: McpTransport) {
    this.transport = transport;
  }

  get protocolVersion(): string | null {
    return this.info?.protocolVersion ?? null;
  }

  async initialize(): Promise<McpInitializeResult> {
    const result = await this.transport.request<McpInitializeResult>(
      "initialize",
      {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO,
      },
      { timeoutMs: INIT_TIMEOUT_MS },
    );
    if (!result || typeof result.protocolVersion !== "string") {
      throw new Error("The MCP server returned an invalid initialize response.");
    }
    this.info = result;
    if (this.transport instanceof HttpTransport) {
      this.transport.setProtocolVersion(result.protocolVersion);
    }
    await this.transport.notify("notifications/initialized");
    if (this.transport instanceof HttpTransport) this.transport.startNotifications();
    return result;
  }

  /** Every tool the server publishes; follows `nextCursor` until the list is complete. */
  async listTools(): Promise<McpToolInfo[]> {
    const tools = new Map<string, McpToolInfo>();
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    while (true) {
      const result = await this.transport.request<{ tools?: McpToolInfo[]; nextCursor?: string }>(
        "tools/list",
        cursor ? { cursor } : undefined,
        { timeoutMs: LIST_TIMEOUT_MS },
      );
      for (const tool of result?.tools ?? []) {
        if (tool?.name) tools.set(tool.name, tool);
      }
      const next = result?.nextCursor;
      if (!next || seenCursors.has(next)) break;
      seenCursors.add(next);
      cursor = next;
    }
    return [...tools.values()];
  }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpToolResult> {
    const result = await this.transport.request<McpToolResult>(
      "tools/call",
      { name, arguments: args },
      { signal, timeoutMs: CALL_TIMEOUT_MS },
    );
    return result ?? {};
  }

  async close(): Promise<void> {
    await this.transport.close();
  }
}

export interface FormattedToolResult {
  text: string;
  images: string[];
  isError: boolean;
}

function resourceText(part: McpContentPart): string {
  const resource = part.resource ?? {};
  const uri = resource.uri ?? part.uri ?? "resource";
  if (typeof resource.text === "string") return `[${uri}]\n${resource.text}`;
  if (typeof resource.blob === "string") {
    return `[${uri}] binary resource (${resource.mimeType ?? "unknown type"}, ${resource.blob.length} base64 chars)`;
  }
  return `[${uri}]`;
}

/** Turn MCP content parts into text the model can read, collecting images separately. */
export function formatToolResult(result: McpToolResult): FormattedToolResult {
  const lines: string[] = [];
  const images: string[] = [];
  for (const part of result.content ?? []) {
    switch (part.type) {
      case "text":
        if (typeof part.text === "string") lines.push(part.text);
        break;
      case "image": {
        const mime = part.mimeType ?? "image/png";
        if (typeof part.data === "string" && part.data) {
          images.push(`data:${mime};base64,${part.data}`);
          lines.push(`[image attached: ${mime}]`);
        } else if (typeof part.uri === "string") {
          lines.push(`[image: ${part.uri}]`);
        }
        break;
      }
      case "audio":
        lines.push(`[audio: ${part.mimeType ?? "unknown type"}]`);
        break;
      case "resource":
        lines.push(resourceText(part));
        break;
      case "resource_link":
        lines.push(`[link] ${part.name ?? part.uri ?? "resource"}${part.uri ? ` — ${part.uri}` : ""}`);
        break;
      default:
        lines.push(typeof part.text === "string" ? part.text : JSON.stringify(part));
        break;
    }
  }
  if (result.structuredContent !== undefined && result.structuredContent !== null) {
    try {
      const json = JSON.stringify(result.structuredContent, null, 2);
      if (!lines.length) lines.push(json);
      else if (json.length <= 8000) lines.push(`\nStructured content:\n${json}`);
    } catch {
      // circular or otherwise unserialisable payloads are skipped
    }
  }
  const text = lines.join("\n").trim();
  return {
    text: text || "The MCP server returned no content.",
    images,
    isError: result.isError === true,
  };
}
