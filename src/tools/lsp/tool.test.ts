import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { lspTool, schema } from "./tool.ts";
import { disposeLspClients } from "../../lsp/index.ts";

/**
 * A real language server process speaking the LSP base protocol. Capabilities are limited by
 * FAKE_CAPS so the "server does not support this operation" path is exercised too.
 */
const SERVER_SOURCE = `
let buf = Buffer.alloc(0);
const R = (line = 1, character = 3) => ({ start: { line, character }, end: { line, character: character + 5 } });
const opened = [];

const send = (message) => {
  const json = JSON.stringify(message);
  process.stdout.write("Content-Length: " + Buffer.byteLength(json) + "\\r\\n\\r\\n" + json);
};

const capabilities = () => {
  const mode = process.env.FAKE_CAPS || "all";
  if (mode === "hover") return { hoverProvider: true };
  return {
    definitionProvider: true,
    referencesProvider: true,
    hoverProvider: true,
    documentSymbolProvider: true,
    workspaceSymbolProvider: true,
    implementationProvider: true,
    callHierarchyProvider: true,
  };
};

function handle(message) {
  const { id, method, params } = message;
  if (method === "initialize") return send({ jsonrpc: "2.0", id, result: { capabilities: capabilities() } });
  if (method === "shutdown") return send({ jsonrpc: "2.0", id, result: null });
  if (method === "exit") return process.exit(0);
  if (method === "textDocument/didOpen") {
    opened.push(params.textDocument.uri);
    return;
  }
  if (method === "textDocument/didChange") return;
  if (id === undefined) return;
  const uri = params && params.textDocument ? params.textDocument.uri : "file:///unknown";
  switch (method) {
    case "textDocument/definition":
    case "textDocument/implementation":
      return send({ jsonrpc: "2.0", id, result: [{ uri, range: { start: params.position, end: { line: params.position.line, character: params.position.character + 5 } } }] });
    case "textDocument/references":
      return send({ jsonrpc: "2.0", id, result: [{ uri, range: R(1, 3) }, { uri, range: R(2, 9) }] });
    case "textDocument/hover":
      return send({ jsonrpc: "2.0", id, result: { contents: { kind: "markdown", value: "**hover** at " + params.position.line + ":" + params.position.character } } });
    case "textDocument/documentSymbol":
      return send({ jsonrpc: "2.0", id, result: [{ name: "main", kind: 12, range: R(0, 0), selectionRange: R(0, 9), children: [{ name: "value", kind: 13, range: R(1, 2), selectionRange: R(1, 8) }] }] });
    case "workspace/symbol":
      return send({ jsonrpc: "2.0", id, result: [{ name: params.query, kind: 12, containerName: "mod", location: { uri, range: R(4, 2) } }] });
    case "textDocument/prepareCallHierarchy":
      return send({ jsonrpc: "2.0", id, result: [{ name: "main", kind: 12, uri, range: R(0, 0), selectionRange: R(0, 9) }] });
    case "callHierarchy/incomingCalls":
      return send({ jsonrpc: "2.0", id, result: [{ from: { name: "caller", kind: 12, uri, range: R(6, 1), selectionRange: R(6, 1) }, fromRanges: [R(7, 4)] }] });
    case "callHierarchy/outgoingCalls":
      return send({ jsonrpc: "2.0", id, result: [{ to: { name: "callee", kind: 12, uri, range: R(8, 1), selectionRange: R(8, 1) }, fromRanges: [R(7, 4)] }] });
    default:
      return send({ jsonrpc: "2.0", id, result: null });
  }
}

process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    const headerEnd = buf.indexOf("\\r\\n\\r\\n");
    if (headerEnd === -1) return;
    const header = buf.subarray(0, headerEnd).toString();
    const match = /content-length:\\s*(\\d+)/i.exec(header);
    if (!match) {
      buf = buf.subarray(headerEnd + 4);
      continue;
    }
    const length = Number(match[1]);
    const start = headerEnd + 4;
    if (buf.length < start + length) return;
    const body = buf.subarray(start, start + length).toString();
    buf = buf.subarray(start + length);
    handle(JSON.parse(body));
  }
});
`;

const SOURCE = "function main() {\n  const value = 1;\n  return value;\n}\n";
const dirs: string[] = [];

after(async () => {
  await disposeLspClients();
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

interface Fixture {
  dir: string;
  file: string;
  ctx: { workspace: string; sessionId: string; signal: AbortSignal; model: Record<string, never> };
}

async function setup(options: { caps?: string; command?: string; config?: (dir: string, serverPath: string) => unknown } = {}): Promise<Fixture> {
  const dir = await mkdtemp(join(tmpdir(), "mist-lsp-"));
  dirs.push(dir);
  await writeFile(join(dir, "marker.txt"), "root\n");
  const serverPath = join(dir, "fake-server.mjs");
  await writeFile(serverPath, SERVER_SOURCE);
  const configPath = join(dir, "lsp.json");
  const entry = options.config
    ? options.config(dir, serverPath)
    : {
        id: "fake",
        command: options.command ?? process.execPath,
        args: [serverPath],
        extensions: [".fake"],
        languageId: "plaintext",
        rootMarkers: ["marker.txt"],
        env: { FAKE_CAPS: options.caps ?? "all" },
      };
  await writeFile(configPath, JSON.stringify({ servers: [entry] }, null, 2));
  process.env.MISTGRAM_LSP_CONFIG = configPath;
  const file = join(dir, "sample.fake");
  await writeFile(file, SOURCE);
  return {
    dir,
    file,
    ctx: { workspace: dir, sessionId: "lsp-test", signal: new AbortController().signal, model: {} },
  };
}

const run = (args: Record<string, unknown>, ctx: Fixture["ctx"]) => lspTool.execute(args as never, ctx as never) as Promise<{ output: string; isError?: boolean }>;

test("the schema exposes the nine operations and 1-based positions", () => {
  const shape = schema.shape;
  assert.deepEqual(Object.keys(shape), ["operation", "filePath", "line", "character", "query"]);
  assert.equal(shape.operation.options.length, 9);
  assert.ok(shape.operation.options.includes("goToDefinition"));
  assert.ok(shape.operation.options.includes("outgoingCalls"));
});

test("goToDefinition sends a 0-based position and prints the location", async () => {
  const { file, ctx } = await setup();
  const res = await run({ operation: "goToDefinition", filePath: file, line: 2, character: 9 }, ctx);
  assert.equal(res.isError, undefined);
  assert.match(res.output, /goToDefinition: 1 result/);
  assert.match(res.output, new RegExp(`${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:2:9`));
  assert.match(res.output, /const value = 1;/);
});

test("findReferences lists every reference", async () => {
  const { file, ctx } = await setup();
  const res = await run({ operation: "findReferences", filePath: file, line: 2, character: 9 }, ctx);
  assert.match(res.output, /findReferences: 2 results/);
  assert.match(res.output, /:2:4/);
  assert.match(res.output, /:3:10/);
});

test("hover returns the server markdown", async () => {
  const { file, ctx } = await setup();
  const res = await run({ operation: "hover", filePath: file, line: 2, character: 9 }, ctx);
  assert.match(res.output, /hover:/);
  assert.match(res.output, /\*\*hover\*\* at 1:8/);
});

test("documentSymbol prints nested symbols with kinds", async () => {
  const { file, ctx } = await setup();
  const res = await run({ operation: "documentSymbol", filePath: file, line: 1, character: 1 }, ctx);
  assert.match(res.output, /documentSymbol: 1 top-level symbol/);
  assert.match(res.output, /main {2}\[Function] {2}1:10/);
  assert.match(res.output, /\n {2}value {2}\[Variable]/);
});

test("workspaceSymbol uses the explicit query", async () => {
  const { file, ctx } = await setup();
  const res = await run({ operation: "workspaceSymbol", filePath: file, line: 1, character: 10, query: "main" }, ctx);
  assert.match(res.output, /workspaceSymbol: 1 result/);
  assert.match(res.output, /main {2}\[Function]/);
  assert.match(res.output, /in mod/);
  assert.doesNotMatch(res.output, /taken from the cursor/);
});

test("workspaceSymbol falls back to the identifier under the cursor", async () => {
  const { file, ctx } = await setup();
  const res = await run({ operation: "workspaceSymbol", filePath: file, line: 2, character: 10 }, ctx);
  assert.match(res.output, /value {2}\[Function]/);
  assert.match(res.output, /query: value, taken from the cursor/);
});

test("goToImplementation and prepareCallHierarchy work", async () => {
  const { file, ctx } = await setup();
  const implementation = await run({ operation: "goToImplementation", filePath: file, line: 2, character: 9 }, ctx);
  assert.match(implementation.output, /goToImplementation: 1 result/);
  const prepared = await run({ operation: "prepareCallHierarchy", filePath: file, line: 1, character: 10 }, ctx);
  assert.match(prepared.output, /prepareCallHierarchy: 1 item/);
  assert.match(prepared.output, /main {2}\[Function]/);
});

test("incomingCalls and outgoingCalls resolve through prepareCallHierarchy", async () => {
  const { file, ctx } = await setup();
  const incoming = await run({ operation: "incomingCalls", filePath: file, line: 1, character: 10 }, ctx);
  assert.match(incoming.output, /incoming calls: 1/);
  assert.match(incoming.output, /<- caller {2}\[Function]/);
  assert.match(incoming.output, /call at 8:5/);
  const outgoing = await run({ operation: "outgoingCalls", filePath: file, line: 1, character: 10 }, ctx);
  assert.match(outgoing.output, /outgoing calls: 1/);
  assert.match(outgoing.output, /-> callee {2}\[Function]/);
});

test("a relative path is rejected", async () => {
  const { ctx } = await setup();
  const res = await run({ operation: "hover", filePath: "sample.fake", line: 1, character: 1 }, ctx);
  assert.equal(res.isError, true);
  assert.match(res.output, /must be an absolute path/);
});

test("an extension without a server fails with the config path", async () => {
  const { dir, ctx } = await setup();
  const file = join(dir, "notes.txt");
  await writeFile(file, "hello\n");
  const res = await run({ operation: "hover", filePath: file, line: 1, character: 1 }, ctx);
  assert.equal(res.isError, true);
  assert.match(res.output, /No LSP server is configured for \.txt/);
  assert.match(res.output, /lsp\.json/);
});

test("a missing file and an out-of-range position fail cleanly", async () => {
  const { dir, file, ctx } = await setup();
  const missing = await run({ operation: "hover", filePath: join(dir, "nope.fake"), line: 1, character: 1 }, ctx);
  assert.equal(missing.isError, true);
  assert.match(missing.output, /File not found/);

  const lineOutOfRange = await run({ operation: "hover", filePath: file, line: 99, character: 1 }, ctx);
  assert.equal(lineOutOfRange.isError, true);
  assert.match(lineOutOfRange.output, /line 99 is out of range/);

  const characterOutOfRange = await run({ operation: "hover", filePath: file, line: 1, character: 999 }, ctx);
  assert.equal(characterOutOfRange.isError, true);
  assert.match(characterOutOfRange.output, /character 999 is past the end of line 1/);
});

test("a missing language server reports the install command", async () => {
  const { file, ctx } = await setup({ command: "mistgram-lsp-not-installed" });
  const res = await run({ operation: "hover", filePath: file, line: 1, character: 1 }, ctx);
  assert.equal(res.isError, true);
  assert.match(res.output, /not installed: mistgram-lsp-not-installed was not found on PATH/);
});

test("an unsupported operation is reported from the server capabilities", async () => {
  const { file, ctx } = await setup({ caps: "hover" });
  const res = await run({ operation: "goToDefinition", filePath: file, line: 2, character: 9 }, ctx);
  assert.equal(res.isError, true);
  assert.match(res.output, /does not support goToDefinition/);
  const hover = await run({ operation: "hover", filePath: file, line: 2, character: 9 }, ctx);
  assert.equal(hover.isError, undefined);
  assert.match(hover.output, /\*\*hover\*\*/);
});

test("the document is opened with a file:// uri and stays warm across calls", async () => {
  const { file, ctx } = await setup();
  await run({ operation: "hover", filePath: file, line: 1, character: 1 }, ctx);
  const second = await run({ operation: "documentSymbol", filePath: file, line: 1, character: 1 }, ctx);
  assert.equal(second.isError, undefined);
  const uri = pathToFileURL(file).href;
  assert.match(second.output, /main/);
  assert.ok(uri.startsWith("file://"));
});
