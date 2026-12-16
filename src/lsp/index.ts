import { readFile, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { fail, ok, type ToolContext, type ToolResult } from "../tools/types.ts";
import { requireAbsolute } from "../util/fs.ts";
import { createLogger } from "../util/logger.ts";
import {
  LspClient,
  type LspCallHierarchyItem,
  type LspHover,
  type LspSymbol,
} from "./client.ts";
import {
  SourceCache,
  formatCallHierarchyItems,
  formatDocumentSymbols,
  formatHover,
  formatIncomingCalls,
  formatLocations,
  formatOutgoingCalls,
  formatWorkspaceSymbols,
  normalizeLocations,
} from "./format.ts";
import { commandAvailable, installHint, loadServerConfigs, resolveServer, type ResolvedServer } from "./servers.ts";

const log = createLogger("lsp");

export const LSP_OPERATIONS = [
  "goToDefinition",
  "findReferences",
  "hover",
  "documentSymbol",
  "workspaceSymbol",
  "goToImplementation",
  "prepareCallHierarchy",
  "incomingCalls",
  "outgoingCalls",
] as const;

export type LspOperation = (typeof LSP_OPERATIONS)[number];

const CAPABILITY_BY_OPERATION: Record<LspOperation, string> = {
  goToDefinition: "definitionProvider",
  findReferences: "referencesProvider",
  hover: "hoverProvider",
  documentSymbol: "documentSymbolProvider",
  workspaceSymbol: "workspaceSymbolProvider",
  goToImplementation: "implementationProvider",
  prepareCallHierarchy: "callHierarchyProvider",
  incomingCalls: "callHierarchyProvider",
  outgoingCalls: "callHierarchyProvider",
};

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const IDLE_MS = 10 * 60_000;
const REAP_INTERVAL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

interface Entry {
  client: LspClient;
  lastUsed: number;
}

const entries = new Map<string, Entry>();
const starting = new Map<string, Promise<LspClient>>();
let reaper: NodeJS.Timeout | null = null;
let exitHook = false;

function clientKey(server: ResolvedServer): string {
  return `${server.config.id}:${server.config.command}:${server.root}`;
}

function startReaper(): void {
  if (reaper) return;
  reaper = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of entries) {
      if (now - entry.lastUsed < IDLE_MS) continue;
      entries.delete(key);
      void entry.client.dispose();
    }
    if (!entries.size && !starting.size && reaper) {
      clearInterval(reaper);
      reaper = null;
    }
  }, REAP_INTERVAL_MS);
  reaper.unref();
}

async function getClient(server: ResolvedServer): Promise<LspClient> {
  const key = clientKey(server);
  const cached = entries.get(key);
  if (cached) {
    cached.lastUsed = Date.now();
    return cached.client;
  }
  const inFlight = starting.get(key);
  if (inFlight) return inFlight;
  const promise = (async () => {
    const client = await LspClient.start(server.config, server.root);
    entries.set(key, { client, lastUsed: Date.now() });
    startReaper();
    if (!exitHook) {
      exitHook = true;
      process.once("exit", () => {
        for (const entry of entries.values()) entry.client.killNow();
      });
    }
    return client;
  })();
  starting.set(key, promise);
  try {
    return await promise;
  } finally {
    starting.delete(key);
  }
}

/** Stop every language server this process started (shutdown and tests). */
export async function disposeLspClients(): Promise<void> {
  const clients = [...entries.values()].map((entry) => entry.client);
  entries.clear();
  starting.clear();
  if (reaper) {
    clearInterval(reaper);
    reaper = null;
  }
  await Promise.all(clients.map((client) => client.dispose()));
}

export interface LspRequestArgs {
  operation: LspOperation;
  filePath: string;
  line: number;
  character: number;
  query?: string;
}

const isWordChar = (ch: string | undefined): boolean => Boolean(ch && /[\w$]/.test(ch));

function identifierAt(text: string, line: number, character: number): string | null {
  const lineText = (text.split("\n")[line - 1] ?? "").replace(/\r$/, "");
  const isWord = isWordChar;
  let index = Math.min(character - 1, Math.max(lineText.length - 1, 0));
  if (!isWord(lineText[index]) && isWord(lineText[index - 1])) index -= 1;
  if (!isWord(lineText[index])) return null;
  let start = index;
  let end = index + 1;
  while (start > 0 && isWord(lineText[start - 1])) start -= 1;
  while (end < lineText.length && isWord(lineText[end])) end += 1;
  return lineText.slice(start, end) || null;
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("aborted"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function callHierarchyEntries(
  client: LspClient,
  items: LspCallHierarchyItem[],
  direction: "incoming" | "outgoing",
): Promise<{ item: LspCallHierarchyItem; calls: any[] }[]> {
  const out: { item: LspCallHierarchyItem; calls: any[] }[] = [];
  for (const item of items.slice(0, 5)) {
    const calls = (await client.request(
      direction === "incoming" ? "callHierarchy/incomingCalls" : "callHierarchy/outgoingCalls",
      { item },
      REQUEST_TIMEOUT_MS,
    )) as any[] | null;
    out.push({ item, calls: calls ?? [] });
  }
  return out;
}

/**
 * Resolve the server for the file, sync the document and run one LSP operation, returning text the
 * model can read directly. Servers are cached per (server, root) and reaped after 10 idle minutes.
 */
export async function runLspOperation(args: LspRequestArgs, ctx: ToolContext): Promise<ToolResult> {
  let filePath: string;
  try {
    filePath = requireAbsolute(args.filePath, "filePath");
  } catch (err) {
    return fail((err as Error).message);
  }

  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile()) return fail(`File not found: ${filePath}`);
  if (info.size > MAX_FILE_BYTES) return fail(`File is too large for LSP (${info.size} bytes): ${filePath}`);

  const text = await readFile(filePath, "utf8");
  const lines = text.split("\n");
  if (args.line > lines.length) {
    return fail(`line ${args.line} is out of range: ${filePath} has ${lines.length} lines`);
  }
  const lineText = (lines[args.line - 1] ?? "").replace(/\r$/, "");
  if (args.character > lineText.length + 1) {
    return fail(`character ${args.character} is past the end of line ${args.line} (${lineText.length} characters)`);
  }

  const { servers, configFile, warning } = await loadServerConfigs();
  let server: ResolvedServer;
  try {
    server = resolveServer(filePath, ctx.workspace, servers, configFile);
  } catch (err) {
    return fail(`${(err as Error).message}${warning ? ` (${warning})` : ""}`);
  }
  if (!commandAvailable(server.config.command)) {
    return fail(
      `The ${server.config.id} language server is not installed: ${server.config.command} was not found on PATH. ${installHint(server.config)}`,
    );
  }

  const position = { line: args.line - 1, character: args.character - 1 };
  const uri = pathToFileURL(filePath).href;

  try {
    const client = await withAbort(getClient(server), ctx.signal);
    const capability = CAPABILITY_BY_OPERATION[args.operation];
    if (!client.supports(capability)) {
      return fail(`The ${server.config.id} language server does not support ${args.operation} (${capability} is false).`);
    }
    await client.syncDocument(filePath, server.languageId, text);

    const document = { textDocument: { uri } };
    const sources = new SourceCache();
    const timeout = REQUEST_TIMEOUT_MS;

    switch (args.operation) {
      case "goToDefinition": {
        const result = await withAbort(client.request("textDocument/definition", { ...document, position }, timeout), ctx.signal);
        return ok(await formatLocations("goToDefinition", normalizeLocations(result), sources));
      }
      case "findReferences": {
        const result = await withAbort(
          client.request("textDocument/references", { ...document, position, context: { includeDeclaration: true } }, timeout),
          ctx.signal,
        );
        return ok(await formatLocations("findReferences", normalizeLocations(result), sources));
      }
      case "goToImplementation": {
        const result = await withAbort(client.request("textDocument/implementation", { ...document, position }, timeout), ctx.signal);
        return ok(await formatLocations("goToImplementation", normalizeLocations(result), sources));
      }
      case "hover": {
        const result = await withAbort(client.request<LspHover | null>("textDocument/hover", { ...document, position }, timeout), ctx.signal);
        return ok(formatHover(result));
      }
      case "documentSymbol": {
        const result = await withAbort(
          client.request<LspSymbol[] | null>("textDocument/documentSymbol", document, timeout),
          ctx.signal,
        );
        return ok(formatDocumentSymbols(result, uri));
      }
      case "workspaceSymbol": {
        const query = args.query?.trim() || identifierAt(text, args.line, args.character);
        if (!query) {
          return fail("workspaceSymbol needs a query, and there is no identifier at the cursor to fall back to.");
        }
        const result = await withAbort(
          client.request<LspSymbol[] | null>("workspace/symbol", { query }, timeout),
          ctx.signal,
        );
        return ok(`${formatWorkspaceSymbols(result)}${args.query ? "" : `\n(query: ${query}, taken from the cursor)`}`);
      }
      case "prepareCallHierarchy": {
        const items = await withAbort(
          client.request<LspCallHierarchyItem[] | null>("textDocument/prepareCallHierarchy", { ...document, position }, timeout),
          ctx.signal,
        );
        return ok(formatCallHierarchyItems(items));
      }
      case "incomingCalls":
      case "outgoingCalls": {
        const items = (await withAbort(
          client.request<LspCallHierarchyItem[] | null>("textDocument/prepareCallHierarchy", { ...document, position }, timeout),
          ctx.signal,
        )) ?? [];
        if (!items.length) return ok(`${args.operation}: no symbol at this position`);
        const hierarchy = await withAbort(
          callHierarchyEntries(client, items, args.operation === "incomingCalls" ? "incoming" : "outgoing"),
          ctx.signal,
        );
        return ok(args.operation === "incomingCalls" ? formatIncomingCalls(hierarchy) : formatOutgoingCalls(hierarchy));
      }
      default:
        return fail(`Unsupported operation: ${String(args.operation)}`);
    }
  } catch (err) {
    const message = (err as Error).message;
    if (message === "aborted") return fail("lsp request aborted");
    log.warn(`lsp ${args.operation} failed for ${filePath}: ${message}`);
    return fail(`lsp ${args.operation} failed: ${message}`);
  }
}
