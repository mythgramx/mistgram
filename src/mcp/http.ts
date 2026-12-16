import { readSse, rpcError, type RawMessage } from "./rpc.ts";
import {
  McpAuthError,
  McpSessionExpiredError,
  type McpRequestOptions,
  type McpTransport,
  type McpTransportOptions,
} from "./types.ts";

export class HttpFallbackError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpFallbackError";
    this.status = status;
  }
}

export interface HttpTransportOptions extends McpTransportOptions {
  url: string;
  /** Headers for every request; called per request so refreshed tokens apply immediately. */
  authHeaders?: () => Promise<Record<string, string>>;
  /** Called once on 401/403 so the caller can refresh tokens and return new headers. */
  onUnauthorized?: () => Promise<Record<string, string> | null>;
}

const DEFAULT_TIMEOUT_MS = 120_000;

/** A POST that carried no answer for the caller; the response arrives on an SSE stream instead. */
const NO_RESPONSE = Symbol("mcp-no-response");

interface Pending {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * MCP Streamable HTTP transport (protocol 2025-03-26 and later).
 *
 * Every message is one POST; the server answers with JSON or an SSE stream.
 * If the server predates this transport (HTTP+SSE from 2024-11-05), the
 * initialize POST fails with a 4xx and we fall back to the legacy endpoint
 * handshake.
 */
export class HttpTransport implements McpTransport {
  kind: "http" | "sse" = "http";
  private readonly url: string;
  private readonly options: HttpTransportOptions;
  private sessionId: string | null = null;
  private protocolVersion: string | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private closed = false;
  private legacyEndpoint: string | null = null;
  private legacyStream: AbortController | null = null;
  private listener: AbortController | null = null;
  private listenerStarted = false;

  constructor(options: HttpTransportOptions) {
    this.url = options.url;
    this.options = options;
  }

  setProtocolVersion(version: string): void {
    this.protocolVersion = version;
  }

  private async headers(): Promise<Record<string, string>> {
    const auth = this.options.authHeaders ? await this.options.authHeaders() : {};
    return {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
      ...(this.protocolVersion ? { "mcp-protocol-version": this.protocolVersion } : {}),
      ...auth,
    };
  }

  private dispatch(message: RawMessage): void {
    if (message.method) {
      if (message.id === undefined || message.id === null) {
        this.options.onNotification?.(message.method, message.params);
        return;
      }
      // Server → client request: answer what we can, refuse the rest.
      const id = message.id;
      if (message.method === "ping") void this.post({ jsonrpc: "2.0", id, result: {} }).catch(() => {});
      else if (message.method === "roots/list") {
        void this.post({ jsonrpc: "2.0", id, result: { roots: [] } }).catch(() => {});
      } else {
        void this.post({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Mistgram does not support ${message.method}.` },
        }).catch(() => {});
      }
      return;
    }
    if (typeof message.id !== "number") return;
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(rpcError(entry.method, message.error));
    else entry.resolve(message.result);
  }

  /** POST one JSON-RPC message and consume its response (JSON or SSE). */
  private async post(message: RawMessage, signal?: AbortSignal): Promise<unknown> {
    const target = this.legacyEndpoint ?? this.url;
    const headers = await this.headers();
    const response = await fetch(target, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
      signal,
    });

    const sessionId = response.headers.get("mcp-session-id");
    if (sessionId) this.sessionId = sessionId;

    if (response.status === 401 || response.status === 403) {
      const detail = await response.text().catch(() => "");
      throw new McpAuthError(
        detail.slice(0, 400) || `The MCP server rejected the request (${response.status}).`,
        response.status,
        response.headers.get("www-authenticate"),
      );
    }
    if (response.status === 404 && this.sessionId) {
      throw new McpSessionExpiredError();
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      const error = new Error(
        `MCP server returned ${response.status}${detail ? `: ${detail.slice(0, 400)}` : ""}`,
      );
      if (!this.sessionId && !this.legacyEndpoint && response.status >= 400 && response.status < 500) {
        throw new HttpFallbackError(response.status, error.message);
      }
      throw error;
    }
    if (response.status === 202) {
      await response.body?.cancel().catch(() => {});
      return NO_RESPONSE;
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/event-stream") && response.body) {
      let result: unknown = undefined;
      let settled = false;
      for await (const event of readSse(response.body)) {
        const parsed = safeParse(event.data);
        if (!parsed) continue;
        if (parsed.id !== undefined && parsed.id !== null && !parsed.method) {
          const pending = typeof parsed.id === "number" ? this.pending.get(parsed.id) : undefined;
          if (pending) {
            this.pending.delete(parsed.id as number);
            clearTimeout(pending.timer);
            if (parsed.error) pending.reject(rpcError(pending.method, parsed.error));
            else pending.resolve(parsed.result);
          }
          if (typeof message.id === "number" && parsed.id === message.id) {
            result = parsed.error ? undefined : parsed.result;
            settled = true;
            break;
          }
          continue;
        }
        this.dispatch(parsed);
      }
      if (typeof message.id === "number" && !settled) {
        const pending = this.pending.get(message.id);
        if (pending) {
          this.pending.delete(message.id);
          clearTimeout(pending.timer);
          pending.reject(new Error("The MCP server closed the stream before answering."));
        }
      }
      return settled ? result : NO_RESPONSE;
    }

    const text = await response.text();
    const parsed = safeParse(text);
    if (!parsed) return NO_RESPONSE;
    if (typeof message.id === "number" && parsed.id === message.id) {
      if (parsed.error) throw rpcError("request", parsed.error);
      return parsed.result;
    }
    this.dispatch(parsed);
    return NO_RESPONSE;
  }

  private async legacyConnect(): Promise<void> {
    const controller = new AbortController();
    this.legacyStream = controller;
    const response = await fetch(this.url, {
      method: "GET",
      headers: { accept: "text/event-stream", ...(await this.headers()) },
      signal: controller.signal,
    });
    if (!response.ok || !response.body) {
      throw new Error(
        `This MCP server does not support the Streamable HTTP transport and its SSE endpoint returned ${response.status}.`,
      );
    }
    // One reader for the whole connection: the endpoint event resolves the handshake and every
    // later message is dispatched to pending requests.
    const endpointReady = (() => {
      let resolve!: (value: string) => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<string>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    })();
    const timer = setTimeout(
      () => endpointReady.reject(new Error("The MCP server did not send an SSE endpoint event.")),
      15_000,
    );
    void (async () => {
      try {
        for await (const event of readSse(response.body!)) {
          if (event.event === "endpoint") {
            endpointReady.resolve(new URL(event.data, this.url).toString());
            continue;
          }
          const parsed = safeParse(event.data);
          if (parsed) this.dispatch(parsed);
        }
        endpointReady.reject(new Error("The MCP server closed the SSE stream."));
      } catch (err) {
        endpointReady.reject(err as Error);
      }
    })();
    try {
      this.legacyEndpoint = await endpointReady.promise;
    } finally {
      clearTimeout(timer);
    }
    this.kind = "sse";
  }

  /** Best-effort GET stream so server notifications (tools/list_changed) arrive live. */
  private startListener(): void {
    if (this.listenerStarted || this.legacyEndpoint || this.closed) return;
    this.listenerStarted = true;
    const controller = new AbortController();
    this.listener = controller;
    void (async () => {
      try {
        const response = await fetch(this.url, {
          method: "GET",
          headers: { accept: "text/event-stream", ...(await this.headers()) },
          signal: controller.signal,
        });
        if (!response.ok || !response.body) return;
        for await (const event of readSse(response.body)) {
          const parsed = safeParse(event.data);
          if (parsed) this.dispatch(parsed);
        }
      } catch {
        // optional stream
      }
    })();
  }

  private async requestOnce<T>(
    method: string,
    params: unknown,
    options: McpRequestOptions,
  ): Promise<T> {
    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    return new Promise<T>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request ${method} timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      const onAbort = () => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new DOMException("Aborted", "AbortError"));
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        method,
        resolve: (value) => {
          options.signal?.removeEventListener("abort", onAbort);
          resolve(value as T);
        },
        reject: (error) => {
          options.signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
        timer,
      });
      void this.post({ jsonrpc: "2.0", id, method, params }, options.signal)
        .then((result) => {
          // A 202 means the answer (if any) comes over the SSE stream; keep waiting.
          if (result === NO_RESPONSE) return;
          const entry = this.pending.get(id);
          if (!entry) return;
          this.pending.delete(id);
          clearTimeout(entry.timer);
          options.signal?.removeEventListener("abort", onAbort);
          resolve(result as T);
        })
        .catch((err: Error) => {
          const entry = this.pending.get(id);
          if (!entry) return;
          this.pending.delete(id);
          clearTimeout(entry.timer);
          options.signal?.removeEventListener("abort", onAbort);
          reject(err);
        });
    });
  }

  async request<T = unknown>(method: string, params?: unknown, options: McpRequestOptions = {}): Promise<T> {
    if (this.closed) throw new Error("The MCP server is not connected.");
    try {
      return await this.requestOnce<T>(method, params, options);
    } catch (err) {
      if (err instanceof HttpFallbackError && method === "initialize" && !this.legacyEndpoint) {
        await this.legacyConnect();
        return this.requestOnce<T>(method, params, options);
      }
      if (err instanceof McpAuthError && this.options.onUnauthorized) {
        const headers = await this.options.onUnauthorized();
        if (headers) return this.requestOnce<T>(method, params, options);
      }
      if (err instanceof McpSessionExpiredError) {
        this.sessionId = null;
        throw err;
      }
      throw err;
    }
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (this.closed) return;
    try {
      await this.post({ jsonrpc: "2.0", method, params });
    } catch (err) {
      if (err instanceof HttpFallbackError) return;
      throw err;
    }
  }

  /** Called after a successful initialize so notifications can stream in. */
  startNotifications(): void {
    this.startListener();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.listener?.abort();
    this.legacyStream?.abort();
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("The MCP server was disconnected."));
    }
    this.pending.clear();
    if (this.sessionId && !this.legacyEndpoint) {
      const sessionId = this.sessionId;
      await fetch(this.url, {
        method: "DELETE",
        headers: { ...(await this.headers()), "mcp-session-id": sessionId },
      }).catch(() => {});
    }
  }
}

function safeParse(text: string): RawMessage | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") return null;
    const message = parsed as Record<string, unknown>;
    if (message.jsonrpc !== "2.0") return null;
    return parsed as RawMessage;
  } catch {
    return null;
  }
}
