import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { createLogger } from "../util/logger.ts";
import type { LspServerConfig } from "./servers.ts";

const log = createLogger("lsp");

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspLocation {
  uri: string;
  range: LspRange;
}

export interface LspSymbol {
  name: string;
  kind: number;
  detail?: string;
  containerName?: string;
  location?: LspLocation;
  range?: LspRange;
  selectionRange?: LspRange;
  children?: LspSymbol[];
}

export interface LspCallHierarchyItem {
  name: string;
  kind: number;
  detail?: string;
  uri: string;
  range: LspRange;
  selectionRange: LspRange;
}

export interface LspHover {
  contents: unknown;
  range?: LspRange;
}

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class LspError extends Error {}

/** Minimal capabilities: enough for the nine operations, nothing the servers have to implement. */
const CLIENT_CAPABILITIES = {
  general: { positionEncodings: ["utf-16"] },
  workspace: { symbol: { symbolKind: { valueSet: Array.from({ length: 26 }, (_, i) => i + 1) } }, workspaceFolders: true },
  textDocument: {
    synchronization: { dynamicRegistration: false, didSave: false },
    definition: { linkSupport: true },
    references: {},
    hover: { contentFormat: ["markdown", "plaintext"] },
    documentSymbol: { hierarchicalDocumentSymbolSupport: true },
    implementation: { linkSupport: true },
    callHierarchy: { dynamicRegistration: false },
  },
  window: { workDoneProgress: true },
};

/**
 * A language server over stdio. Messages use the LSP base protocol (`Content-Length` framed JSON-RPC);
 * requests are id-correlated and every server→client request is answered so no server blocks waiting.
 */
export class LspClient {
  readonly id: string;
  readonly root: string;
  capabilities: Record<string, unknown> = {};
  stderrTail: string[] = [];

  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer: Buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private documents = new Map<string, { version: number; text: string }>();
  private syncChain: Promise<void> = Promise.resolve();
  private disposed = false;
  private exited = false;

  constructor(private config: LspServerConfig, root: string) {
    this.id = config.id;
    this.root = root;
  }

  static async start(config: LspServerConfig, root: string): Promise<LspClient> {
    const client = new LspClient(config, root);
    try {
      await client.spawn();
      await client.initialize();
    } catch (err) {
      await client.dispose();
      throw err;
    }
    return client;
  }

  private async spawn(): Promise<void> {
    const child = spawn(this.config.command, this.config.args ?? [], {
      cwd: this.root,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...this.config.env },
    });
    this.child = child;
    child.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().split("\n")) {
        if (!line.trim()) continue;
        this.stderrTail.push(line.slice(0, 500));
        if (this.stderrTail.length > 40) this.stderrTail.shift();
        log.debug(`[${this.id}] ${line}`);
      }
    });
    child.on("exit", (code, signal) => {
      this.exited = true;
      const reason = `language server "${this.config.command}" exited (${signal ?? code})`;
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new LspError(reason));
        this.pending.delete(id);
      }
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => reject(new LspError(`Could not start ${this.config.command}: ${err.message}`));
      child.once("error", onError);
      child.once("spawn", () => {
        child.off("error", onError);
        child.on("error", (err) => log.warn(`[${this.id}] ${err.message}`));
        resolve();
      });
    });
  }

  private async initialize(): Promise<void> {
    const rootUri = pathToFileURL(this.root).href;
    const result = (await this.request("initialize", {
      processId: process.pid,
      clientInfo: { name: "mistgram", version: "1.0.0" },
      rootPath: this.root,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: basename(this.root) }],
      capabilities: CLIENT_CAPABILITIES,
    }, 45_000)) as { capabilities?: Record<string, unknown> } | null;
    this.capabilities = result?.capabilities ?? {};
    await this.notify("initialized", {});
  }

  private onData(chunk: Buffer): void {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    for (;;) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const match = /content-length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      const start = headerEnd + 4;
      if (this.buffer.length < start + length) return;
      const body = this.buffer.subarray(start, start + length).toString("utf8");
      this.buffer = this.buffer.subarray(start + length);
      try {
        this.dispatch(JSON.parse(body));
      } catch (err) {
        log.debug(`[${this.id}] dropped an unparsable message: ${(err as Error).message}`);
      }
    }
  }

  private dispatch(message: any): void {
    if (!message || typeof message !== "object") return;
    if (message.id !== undefined && typeof message.method === "string") {
      this.answerServerRequest(message);
      return;
    }
    if (message.id !== undefined) {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new LspError(`${message.error.message ?? "LSP request failed"}${message.error.code ? ` (${message.error.code})` : ""}`));
      else entry.resolve(message.result ?? null);
      return;
    }
    if (message.method === "window/logMessage" || message.method === "window/showMessage") {
      log.debug(`[${this.id}] ${String(message.params?.message ?? "").slice(0, 300)}`);
    }
  }

  /** Answer the handful of server→client requests that would otherwise stall the server. */
  private answerServerRequest(message: { id: number; method: string; params?: any }): void {
    let result: unknown = null;
    switch (message.method) {
      case "workspace/configuration":
        result = (message.params?.items ?? []).map(() => null);
        break;
      case "workspace/applyEdit":
        result = { applied: false };
        break;
      case "window/showMessageRequest":
      case "window/showDocument":
        result = null;
        break;
      case "client/registerCapability":
      case "client/unregisterCapability":
      case "window/workDoneProgress/create":
      case "workspace/semanticTokens/refresh":
      case "workspace/codeLens/refresh":
      case "workspace/inlayHint/refresh":
      case "workspace/diagnostic/refresh":
        result = null;
        break;
      default:
        result = null;
    }
    this.write({ jsonrpc: "2.0", id: message.id, result });
  }

  private write(message: unknown): void {
    if (!this.child || this.exited) return;
    const json = JSON.stringify(message);
    this.child.stdin.write(`Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}`);
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs = 30_000): Promise<T> {
    if (!this.child || this.exited) return Promise.reject(new LspError(`language server "${this.id}" is not running`));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const tail = this.stderrTail.slice(-3).join(" | ");
        reject(new LspError(`${method} timed out after ${timeoutMs}ms${tail ? `: ${tail}` : ""}`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  /** Open the document once, then send full-text changes; LSP positions must match the buffer the server holds. */
  async syncDocument(path: string, languageId: string, text: string): Promise<void> {
    const run = this.syncChain.then(() => {
      const uri = pathToFileURL(path).href;
      const existing = this.documents.get(path);
      if (!existing) {
        this.documents.set(path, { version: 1, text });
        this.notify("textDocument/didOpen", { textDocument: { uri, languageId, version: 1, text } });
        return;
      }
      if (existing.text === text) return;
      existing.version += 1;
      existing.text = text;
      this.notify("textDocument/didChange", { textDocument: { uri, version: existing.version }, contentChanges: [{ text }] });
    });
    this.syncChain = run.catch(() => undefined);
    await run;
  }

  supports(capability: string): boolean {
    const value = this.capabilities[capability];
    return Boolean(value);
  }

  /** Synchronous last resort for process exit: never leave a language server orphaned. */
  killNow(): void {
    try {
      this.child?.kill("SIGKILL");
    } catch {
      // already gone
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new LspError("language server stopped"));
      this.pending.delete(id);
    }
    try {
      await this.request("shutdown", null, 2000);
    } catch {
      // server already gone
    }
    try {
      this.notify("exit", null);
    } catch {
      // ignore
    }
    const child = this.child;
    if (child && !this.exited) {
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 750);
      timer.unref?.();
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
  }
}
