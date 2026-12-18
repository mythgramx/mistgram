/**
 * ACP entry point: `npx --yes mistgram`.
 *
 * An editor spawns this as a child process and speaks JSON-RPC over stdio. Everything the app
 * configured — provider, API keys, model, custom agents — is reused, and tool calls run on the
 * editor's project folder.
 */
import { ndJsonStream } from "@agentclientprotocol/sdk";
import { resolveAcpRoot } from "./config.ts";

// The ACP channel is stdout. Nothing else may write there.
console.log = console.error;
console.info = console.error;

const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith("-")));
const resolved = resolveAcpRoot();

if (flags.has("--help") || flags.has("-h")) {
  process.stderr.write(
    [
      "mistgram — ACP agent",
      "",
      "Usage: npx --yes mistgram",
      "",
      "Speaks the Agent Client Protocol over stdio. Configure it in your editor:",
      '  { "agent_servers": { "mistgram": { "command": "npx", "args": ["--yes", "mistgram"] } } }',
      "",
      "Environment:",
      "  MISTGRAM_ROOT       folder that holds .mistgram/ (overrides the app config file)",
      "  MISTGRAM_ACP_CONFIG path to the acp.json the Mistgram app writes",
      "",
    ].join("\n"),
  );
  process.exit(0);
}

if (flags.has("--version") || flags.has("-v")) {
  const { version } = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../../package.json", import.meta.url), "utf8"));
  process.stderr.write(`${version}\n`);
  process.exit(0);
}

// datadir reads the root when it is imported, so set it before anything else loads.
process.env.MISTGRAM_ROOT = resolved.root;

const { ensureDatadir } = await import("../datadir/index.ts");
ensureDatadir();

const { db } = await import("../db/index.ts");
const { ensureCustomAgentStore } = await import("../customagents/store.ts");
const { ensureSkillsStore } = await import("../skills/index.ts");
const { ensureArtifactsStore } = await import("../artifacts/index.ts");
const { ensureSlidesStore } = await import("../slides/index.ts");
const { ensureDesignsStore } = await import("../designs/index.ts");
const { ensureSubAgentStore } = await import("../subagents/store.ts");
const { ensureAttachedFilesStore } = await import("../attachments/index.ts");
const { ensureMemoryStore } = await import("../memory/index.ts");
const { ensureKnowledgeStore } = await import("../knowledge/index.ts");
const { ensureConnectorsStore } = await import("../composio/store.ts");
const { ensureSettings: ensureMcpSettings } = await import("../mcp/store.ts");
const { refreshConnectedToolkits } = await import("../composio/tools.ts");
const { refreshAllConnections: refreshMcpConnections, shutdownMcp } = await import("../mcp/manager.ts");
const { createLogger } = await import("../util/logger.ts");
const { createAcpApp } = await import("./app.ts");
const { loadAcpRuntime } = await import("./runtime.ts");

const log = createLogger("acp");

await db.init();
await Promise.all([
  ensureSkillsStore(),
  ensureArtifactsStore(),
  ensureSlidesStore(),
  ensureDesignsStore(),
  ensureSubAgentStore(),
  ensureCustomAgentStore(),
  ensureAttachedFilesStore(),
  ensureMemoryStore(),
  ensureKnowledgeStore(),
  ensureConnectorsStore(),
  ensureMcpSettings(),
]);

let runtime;
try {
  runtime = await loadAcpRuntime();
} catch (err) {
  process.stderr.write(`mistgram: ${(err as Error).message}\n  data: ${resolved.dataDir} (${resolved.source})\n`);
  process.exit(1);
}

const { app } = createAcpApp(runtime);

const { acpAgentManager } = await import("../acpclient/manager.ts");
await acpAgentManager.init();

// Connector and MCP tools come from the app's saved servers; they are not needed to answer
// `initialize`, so they load in the background like the server does.
void refreshConnectedToolkits().catch((err) => log.warn(`connector tools not loaded: ${(err as Error).message}`));
void refreshMcpConnections().catch((err) => log.warn(`MCP servers not connected: ${(err as Error).message}`));

const input = new ReadableStream<Uint8Array>({
  start(controller) {
    process.stdin.on("data", (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)));
    process.stdin.on("end", () => {
      try {
        controller.close();
      } catch {
        // already closed
      }
    });
    process.stdin.on("error", (err) => {
      try {
        controller.error(err);
      } catch {
        // already errored
      }
    });
  },
});

const output = new WritableStream<Uint8Array>({
  write(chunk) {
    return new Promise<void>((done, reject) => {
      process.stdout.write(chunk, (err) => (err ? reject(err) : done()));
    });
  },
});

const connection = app.connect(ndJsonStream(output, input));
log.info(`ACP ready · ${runtime.provider.name} / ${runtime.model.id} · ${resolved.root} (${resolved.source})`);

let closing = false;
async function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  connection.close();
  await shutdownMcp().catch(() => undefined);
  await db.close().catch(() => undefined);
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));
void connection.closed.then(() => shutdown(0));
