/** Loosely typed JSON-RPC envelope used while parsing untrusted transport data. */
export interface RawMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

export const PROTOCOL_VERSION = "2025-06-18";
export const CLIENT_INFO = { name: "mistgram", title: "Mistgram", version: "1.0.0" };

export interface SseEvent {
  event: string;
  data: string;
  id: string | null;
}

/** Minimal Server-Sent Events reader over a fetch response body. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "message";
  let data: string[] = [];
  let id: string | null = null;

  const flush = (): SseEvent | null => {
    if (!data.length) {
      event = "message";
      id = null;
      return null;
    }
    const payload = { event, data: data.join("\n"), id };
    event = "message";
    data = [];
    id = null;
    return payload;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const rawLine = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line === "") {
          const payload = flush();
          if (payload) yield payload;
        } else if (line.startsWith(":")) {
          // comment / keep-alive
        } else {
          const colon = line.indexOf(":");
          const field = colon === -1 ? line : line.slice(0, colon);
          let value2 = colon === -1 ? "" : line.slice(colon + 1);
          if (value2.startsWith(" ")) value2 = value2.slice(1);
          if (field === "event") event = value2;
          else if (field === "data") data.push(value2);
          else if (field === "id") id = value2;
        }
        index = buffer.indexOf("\n");
      }
    }
    const tail = flush();
    if (tail) yield tail;
  } finally {
    try {
      await reader.cancel();
    } catch {
      // the stream may already be closed
    }
  }
}

export function isJsonRpcMessage(value: unknown): value is RawMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  return message.jsonrpc === "2.0" && (typeof message.method === "string" || "result" in message || "error" in message);
}

export function parseMessage(text: string): RawMessage | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isJsonRpcMessage(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** JSON-RPC error → Error with the server's message and code preserved. */
export function rpcError(method: string, error: { code?: number; message?: string; data?: unknown }): Error {
  const message = error.message || `MCP request ${method} failed.`;
  const err = new Error(message) as Error & { code?: number; data?: unknown };
  if (typeof error.code === "number") err.code = error.code;
  if (error.data !== undefined) err.data = error.data;
  return err;
}
