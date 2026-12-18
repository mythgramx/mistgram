import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { agent, methods, RequestError, type AgentApp, type ContentBlock } from "@agentclientprotocol/sdk";
import { Agent, type AgentOptions } from "../agents/agent.ts";
import { datadir } from "../datadir/index.ts";
import type { ModelInfo, ProviderConfig } from "../providers/types.ts";
import type { Attachment } from "../session/events.ts";
import { newId } from "../util/ids.ts";
import { createLogger } from "../util/logger.ts";
import { AcpSession } from "./session.ts";

const log = createLogger("acp");

export interface AcpRuntime {
  provider: ProviderConfig;
  model: ModelInfo;
  systemPrompt: string | null;
  allowedTools: string[];
  reasoningEffort: string | null;
  temperature: number | null;
  maxTokens: number | null;
  agentName: string | null;
  defaultCwd: string;
}

function packageVersion(): string {
  try {
    const raw = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
    return (JSON.parse(raw) as { version?: string }).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

const IMAGE_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

function uriToPath(uri: string): string | null {
  if (!uri.startsWith("file://")) return null;
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
}

/** Turn ACP prompt content into the text + attachments the ReST loop already understands. */
function readPrompt(blocks: ContentBlock[], sessionId: string): { text: string; attachments: Attachment[] } {
  const parts: string[] = [];
  const attachments: Attachment[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "text":
        parts.push(block.text);
        break;
      case "resource_link": {
        const path = uriToPath(block.uri);
        parts.push(path ? `[Referenced file: ${path}]` : `[Referenced resource: ${block.uri}]`);
        if (path) {
          attachments.push({
            id: newId("att"),
            name: block.name ?? basename(path),
            path,
            size: 0,
            mime: block.mimeType ?? null,
          });
        }
        break;
      }
      case "resource": {
        const resource = block.resource;
        const text = "text" in resource && typeof resource.text === "string" ? resource.text : null;
        const uri = "uri" in resource && typeof resource.uri === "string" ? resource.uri : null;
        const path = uri ? uriToPath(uri) : null;
        if (text) {
          parts.push(`[Embedded file${uri ? ` ${uri}` : ""}]\n\`\`\`\n${text}\n\`\`\``);
        } else if (path) {
          parts.push(`[Referenced file: ${path}]`);
          attachments.push({ id: newId("att"), name: basename(path), path, size: 0, mime: resource.mimeType ?? null });
        } else if (uri) {
          parts.push(`[Referenced resource: ${uri}]`);
        }
        break;
      }
      case "image": {
        const ext = IMAGE_EXT[block.mimeType] ?? ".png";
        const dir = join(datadir.uploads, "acp", sessionId);
        const path = join(dir, `${newId("img")}${ext}`);
        try {
          mkdirSync(dir, { recursive: true });
          writeFileSync(path, Buffer.from(block.data, "base64"));
          attachments.push({
            id: newId("att"),
            name: block.uri ? basename(block.uri) : `image${ext}`,
            path,
            size: Buffer.byteLength(block.data, "base64"),
            mime: block.mimeType,
          });
        } catch (err) {
          log.warn(`could not store prompt image: ${(err as Error).message}`);
        }
        break;
      }
      case "audio":
        parts.push("[Audio attachment omitted: this agent does not accept audio input]");
        break;
      default:
        break;
    }
  }
  return { text: parts.join("\n\n").trim(), attachments };
}

export interface AcpAppHandle {
  app: AgentApp;
  sessions: Map<string, AcpSession>;
  runtime: AcpRuntime;
}

export function createAcpApp(runtime: AcpRuntime): AcpAppHandle {
  const sessions = new Map<string, AcpSession>();
  const version = packageVersion();
  const app = agent({ name: "mistgram" });

  app.onRequest(methods.agent.initialize, () => ({
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: false,
      promptCapabilities: { image: true, embeddedContext: true },
    },
    agentInfo: { name: "mistgram", title: "Mistgram", version },
    authMethods: [],
  }));

  app.onRequest(methods.agent.session.new, ({ params, client }) => {
    const requested = typeof params.cwd === "string" && params.cwd ? params.cwd : runtime.defaultCwd;
    const cwd = isAbsolute(requested) ? resolve(requested) : resolve(runtime.defaultCwd, requested);
    const session = new AcpSession(newId("acp"), cwd, runtime.model.contextWindow ?? null, client);
    sessions.set(session.id, session);
    log.info(`session ${session.id} opened in ${cwd}${runtime.agentName ? ` (agent ${runtime.agentName})` : ""}`);
    return { sessionId: session.id };
  });

  app.onRequest(methods.agent.session.prompt, async ({ params, client, signal }) => {
    const session = sessions.get(params.sessionId);
    if (!session) throw RequestError.sessionNotFound(params.sessionId);
    session.client = client;

    const { text, attachments } = readPrompt(params.prompt as ContentBlock[], session.id);
    if (!text && !attachments.length) return { stopReason: "end_turn" as const };

    const run = async () => {
      session.resetAbortController();
      const onCancel = () => session.abort();
      signal.addEventListener("abort", onCancel, { once: true });
      try {
        session.queueMessage(text, attachments);
        const opts: AgentOptions = {
          provider: runtime.provider,
          model: runtime.model,
          customAgent: runtime.agentName,
          systemPrompt: runtime.systemPrompt,
          allowedTools: runtime.allowedTools,
          reasoningEffort: runtime.reasoningEffort,
          temperature: runtime.temperature,
          maxTokens: runtime.maxTokens,
          // An editor has no chat player, so a spoken copy of every answer would be dead weight.
          speech: false,
        };
        await new Agent(session, opts).run();
        if (session.controller.signal.aborted) return { stopReason: "cancelled" as const };
        return { stopReason: "end_turn" as const };
      } finally {
        signal.removeEventListener("abort", onCancel);
        session.flushDeltas();
      }
    };

    // One turn at a time per session; a second prompt waits instead of racing the loop.
    const result = session.turn.then(run, run);
    session.turn = result.catch(() => undefined);
    return result;
  });

  app.onNotification(methods.agent.session.cancel, ({ params }) => {
    const session = sessions.get(params.sessionId);
    if (!session) return;
    session.abort();
  });

  return { app, sessions, runtime };
}
