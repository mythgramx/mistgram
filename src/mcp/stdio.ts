import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { parseMessage, rpcError, type RawMessage } from "./rpc.ts";
import type {
  McpRequestOptions,
  McpTransport,
  McpTransportOptions,
} from "./types.ts";

const STDERR_TAIL_LINES = 40;

/**
 * MCP stdio transport: launches the server as a child process and exchanges
 * newline-delimited JSON-RPC messages over stdin/stdout, as defined by the spec.
 */
export class StdioTransport implements McpTransport {
  readonly kind = "stdio" as const;
  private child: ChildProcessWithoutNullStreams;
  private buffer = "";
  private nextId = 1;
  private pending = new Map<
    number,
    { method: string; resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  private stderrTail: string[] = [];
  private closed = false;
  private readonly options: McpTransportOptions;

  constructor(
    command: string,
    args: string[],
    options: McpTransportOptions & { env?: Record<string, string>; cwd?: string | null },
  ) {
    this.options = options;
    this.child = spawn(command, args, {
      cwd: options.cwd ?? undefined,
      env: { ...process.env, ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
      // Windows resolves npx/node .cmd shims only through the shell.
      shell: process.platform === "win32",
      windowsHide: true,
    });

    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        if (!line.trim()) continue;
        this.stderrTail.push(line);
        if (this.stderrTail.length > STDERR_TAIL_LINES) this.stderrTail.shift();
      }
    });
    this.child.on("error", (err: Error) => this.failAll(`Could not start the MCP server: ${err.message}`));
    this.child.on("exit", (code, signal) => {
      if (this.closed) return;
      const detail = this.stderrTail.length ? `: ${this.stderrTail.slice(-6).join(" | ")}` : "";
      this.failAll(`The MCP server exited (${signal ?? `code ${code}`})${detail}`);
    });
    this.child.stdin.on("error", () => {
      // EPIPE after the child exits is reported through the exit handler.
    });
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line) this.handleMessage(line);
      index = this.buffer.indexOf("\n");
    }
  }

  private handleMessage(line: string): void {
    const message = parseMessage(line);
    if (!message) return;
    if (message.method) {
      if (message.id === undefined || message.id === null) {
        this.options.onNotification?.(message.method, message.params);
        return;
      }
      // Server-initiated request: answer the ones a client can serve, reject the rest.
      const id = message.id;
      if (message.method === "ping") {
        this.write({ jsonrpc: "2.0", id, result: {} });
      } else if (message.method === "roots/list") {
        this.write({ jsonrpc: "2.0", id, result: { roots: [] } });
      } else {
        this.write({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Mistgram does not support ${message.method}.` },
        });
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

  private write(message: RawMessage): void {
    if (this.closed || !this.child.stdin.writable) return;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private failAll(reason: string): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const entry of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    this.closed = true;
    this.options.onClose?.(reason);
  }

  request<T = unknown>(method: string, params?: unknown, options: McpRequestOptions = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error("The MCP server is not running."));
    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? 120_000;
    return new Promise<T>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.notify("notifications/cancelled", { requestId: id, reason: "timeout" }).catch(() => {});
        reject(new Error(`MCP request ${method} timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      const onAbort = () => {
        clearTimeout(timer);
        this.pending.delete(id);
        this.notify("notifications/cancelled", { requestId: id, reason: "aborted" }).catch(() => {});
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
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  async notify(method: string, params?: unknown): Promise<void> {
    this.write({ jsonrpc: "2.0", method, params });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const entry of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("The MCP server was disconnected."));
    }
    try {
      this.child.stdin.end();
    } catch {
      // already closed
    }
    const child = this.child;
    if (!child.killed) child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (!child.killed) child.kill("SIGKILL");
        resolve();
      }, 1500);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  stderr(): string {
    return this.stderrTail.join("\n");
  }
}
