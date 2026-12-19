import express from "express";
import { createServer, type IncomingMessage } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { ensureDatadir, datadir } from "../datadir/index.ts";
import { db } from "../db/index.ts";
import { repo } from "../db/repo.ts";
import { manager } from "../session/manager.ts";
import { globalBus } from "../session/bus.ts";
import { sessionsRouter } from "./routes/sessions.ts";
import { providersRouter } from "./routes/providers.ts";
import { settingsRouter } from "./routes/settings.ts";
import { fsRouter } from "./routes/fs.ts";
import { uploadsRouter } from "./routes/uploads.ts";
import { modelsRouter } from "./routes/models.ts";
import { searchRouter } from "./routes/search.ts";
import { skillsRouter } from "./routes/skills.ts";
import { artifactsRouter } from "./routes/artifacts.ts";
import { slidesRouter } from "./routes/slides.ts";
import { designsRouter } from "./routes/designs.ts";
import { subAgentsRouter } from "./routes/subagents.ts";
import { customAgentsRouter } from "./routes/customAgents.ts";
import { contextRouter } from "./routes/context.ts";
import { workspaceRouter } from "./routes/workspace.ts";
import { browserRouter } from "./routes/browser.ts";
import { connectorsRouter } from "./routes/connectors.ts";
import { mcpRouter } from "./routes/mcp.ts";
import { acpRouter } from "./routes/acp.ts";
import { acpAgentsRouter } from "./routes/acpAgents.ts";
import { memoryRouter } from "./routes/memory.ts";
import { knowledgeRouter } from "./routes/knowledge.ts";
import { ceosRouter } from "./routes/ceos.ts";
import { teamsRouter } from "./routes/teams.ts";
import { automationsRouter } from "./routes/automations.ts";
import { automationHooksRouter } from "./routes/automationHooks.ts";
import { voiceRouter } from "./routes/voice.ts";
import { channelsRouter, channelWebhooksRouter } from "./routes/channels.ts";
import { syncAcpConfig } from "../acp/store.ts";
import { handleTerminalSocket } from "./terminal.ts";
import { ensureSkillsStore } from "../skills/index.ts";
import { ensureMemoryStore } from "../memory/index.ts";
import { ensureKnowledgeStore } from "../knowledge/index.ts";
import { ensureArtifactsStore } from "../artifacts/index.ts";
import { ensureAttachedFilesStore } from "../attachments/index.ts";
import { ensureSlidesStore } from "../slides/index.ts";
import { ensureDesignsStore } from "../designs/index.ts";
import { ensureSubAgentStore } from "../subagents/store.ts";
import { ensureCustomAgentStore } from "../customagents/store.ts";
import { ensureConnectorsStore } from "../composio/store.ts";
import { ensureSettings as ensureMcpSettings } from "../mcp/store.ts";
import { refreshAllConnections as refreshMcpConnections, shutdownMcp } from "../mcp/manager.ts";
import { rememberPublicBaseUrl, requestBaseUrl } from "../mcp/public-url.ts";
import { refreshConnectedToolkits } from "../composio/tools.ts";
import { subAgentManager } from "../subagents/manager.ts";
import { acpAgentManager } from "../acpclient/manager.ts";
import { contextRunManager } from "../context/compact/manager.ts";
import { memoryAgentManager } from "../memory/agent/manager.ts";
import { teamChatManager } from "../teams/manager.ts";
import { scheduleManager } from "../schedules/manager.ts";
import { voiceManager } from "../voice/index.ts";
import { channelManager } from "../channels/manager.ts";
import { createLogger } from "../util/logger.ts";
import { terminals } from "../terminal/index.ts";

const log = createLogger("server");
const PORT = Number(process.env.PORT ?? 1000);

function isLocalHostname(name: string): boolean {
  return name === "localhost" || name === "127.0.0.1" || name === "::1";
}

/**
 * Reject cross-origin WebSocket upgrades. Browsers always send Origin; CLI clients usually do not.
 * Without this a malicious page could open a socket to the local backend.
 */
function isSameOriginRequest(req: IncomingMessage): boolean {
  const fetchSite = String(req.headers["sec-fetch-site"] ?? "").toLowerCase();
  const origin = req.headers.origin;
  const host = req.headers.host;
  log.debug(
    `upgrade origin=${origin ?? "-"} host=${host ?? "-"} xfhost=${String(req.headers["x-forwarded-host"] ?? "-")} site=${fetchSite || "-"}`,
  );
  if (fetchSite === "cross-site") return false;
  if (fetchSite === "same-origin" || fetchSite === "same-site" || fetchSite === "none") return true;
  if (!origin) return true;
  if (!host) return false;
  try {
    const originUrl = new URL(origin);
    if (originUrl.host === host) return true;
    const forwardedHost = req.headers["x-forwarded-host"];
    if (typeof forwardedHost === "string" && originUrl.host === forwardedHost) return true;
    const hostUrl = new URL(`http://${host}`);
    return isLocalHostname(originUrl.hostname) && isLocalHostname(hostUrl.hostname);
  } catch {
    return false;
  }
}

async function main() {
  ensureDatadir();
  const skills = await ensureSkillsStore();
  await ensureAttachedFilesStore();
  const [artifacts, slideProjects, designs] = await Promise.all([
    ensureArtifactsStore(),
    ensureSlidesStore(),
    ensureDesignsStore(),
  ]);
  const subAgents = await ensureSubAgentStore();
  await ensureCustomAgentStore();
  const info = await db.init();
  await ensureMemoryStore();
  await ensureKnowledgeStore();
  await ensureConnectorsStore();
  await ensureMcpSettings();
  await manager.init();
  await subAgentManager.init();
  await acpAgentManager.init();
  await contextRunManager.init();
  await memoryAgentManager.init();
  await teamChatManager.init();
  await scheduleManager.init();
  await channelManager.init();
  // Never awaited: a first Piper start loads onnxruntime and must not delay the HTTP listener.
  void voiceManager.init().catch((err) => log.warn(`voice init failed: ${(err as Error).message}`));
  await refreshConnectedToolkits().catch((err) => log.warn(`connector tools not loaded: ${(err as Error).message}`));
  void refreshMcpConnections().catch((err) => log.warn(`MCP servers not connected: ${(err as Error).message}`));

  if (!(await repo.getSetting("default_workspace"))) {
    await repo.setSetting("default_workspace", datadir.defaultWorkspace);
  }
  if (!(await repo.getSetting("reasoning_effort"))) {
    await repo.setSetting("reasoning_effort", "default");
  }
  if (!(await repo.getSetting("acp_agent"))) {
    await repo.setSetting("acp_agent", "default");
  }
  // Editors run `npx --yes mistgram` from any folder; the shared file points it back at this data.
  await syncAcpConfig().catch((err) => log.warn(`ACP config not written: ${(err as Error).message}`));

  const app = express();
  app.disable("x-powered-by");
  // OAuth callbacks built by agent tools have no request to derive the host from, so remember the
  // origin the browser actually uses.
  app.use((req, _res, next) => {
    rememberPublicBaseUrl(requestBaseUrl(req.headers, req.protocol));
    next();
  });
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", req.headers.origin ?? "*");
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Headers", "content-type, last-event-id");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS");
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });
  // Webhook signatures are computed over the exact bytes, so this router owns its body parser and
  // must be mounted before the global JSON parser.
  app.use("/api/automations/hooks", automationHooksRouter);
  // Channel webhooks and the public webchat need the exact bytes (signatures, XML, multipart).
  app.use("/api/channels", channelWebhooksRouter);
  app.use(express.json({ limit: "128mb" }));
  app.use(express.urlencoded({ extended: true, limit: "128mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      app: "mistgram",
      sqlite: info.version,
      driver: info.driver,
      datadir: datadir.path,
      uptime: Math.round(process.uptime()),
    });
  });

  app.use("/api/sessions", sessionsRouter);
  app.use("/api/providers", providersRouter);
  app.use("/api/settings", settingsRouter);
  app.use("/api/fs", fsRouter);
  app.use("/api/uploads", uploadsRouter);
  app.use("/api/models", modelsRouter);
  app.use("/api/search", searchRouter);
  app.use("/api/skills", skillsRouter);
  app.use("/api/artifacts", artifactsRouter);
  app.use("/api/slides", slidesRouter);
  app.use("/api/designs", designsRouter);
  app.use("/api/subagents", subAgentsRouter);
  app.use("/api/custom-agents", customAgentsRouter);
  app.use("/api/context", contextRouter);
  app.use("/api/workspace", workspaceRouter);
  app.use("/api/browser", browserRouter);
  app.use("/api/connectors", connectorsRouter);
  app.use("/api/mcp", mcpRouter);
  app.use("/api/acp", acpRouter);
  app.use("/api/acp-agents", acpAgentsRouter);
  app.use("/api/memory", memoryRouter);
  app.use("/api/knowledge", knowledgeRouter);
  app.use("/api/teams", teamsRouter);
  app.use("/api/ceos", ceosRouter);
  app.use("/api/automations", automationsRouter);
  app.use("/api/voice", voiceRouter);
  app.use("/api/channels", channelsRouter);

  const webuiDist = join(datadir.root, "webui", "dist");
  if (existsSync(join(webuiDist, "index.html"))) {
    app.use(express.static(webuiDist, { index: false, maxAge: "1h" }));
    app.use((req, res, next) => {
      if (req.method !== "GET" || req.path.startsWith("/api")) return next();
      res.sendFile(join(webuiDist, "index.html"));
    });
  }

  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    log.error(err.message);
    if (!res.headersSent) res.status(500).json({ error: err.message });
  });

  const server = createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const terminalWss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  server.on("upgrade", (req, socket, head) => {
    if (!isSameOriginRequest(req)) {
      socket.destroy();
      return;
    }
    let pathname = "";
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname === "/api/ws") {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
      return;
    }
    if (pathname === "/api/terminal") {
      terminalWss.handleUpgrade(req, socket, head, (ws) => terminalWss.emit("connection", ws, req));
      return;
    }
    socket.destroy();
  });

  wss.on("connection", (ws) => {
    manager
      .list()
      .then((sessions) => ws.send(JSON.stringify({ type: "sessions", sessions })))
      .catch(() => {});
    const listener = (event: unknown) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
    };
    globalBus.on("event", listener);
    ws.on("close", () => globalBus.off("event", listener));
    ws.on("error", () => globalBus.off("event", listener));
  });

  terminalWss.on("connection", (ws, req) => handleTerminalSocket(ws, req));

  server.listen(PORT, () => {
    log.info(`mistgram backend listening on http://localhost:${PORT}`);
    log.info(`sqlite ${info.version} (${info.driver}) at ${datadir.databaseFile}`);
    log.info(`datadir ${datadir.path}`);
    log.info(`skills ${skills.length} registered in ${datadir.skillsFile}`);
    log.info(
      `artifacts ${artifacts.length} · slide projects ${slideProjects.length} · designs ${designs.length} in ${datadir.path}`,
    );
    log.info(`sub-agents ${subAgents.length} registered in ${datadir.subAgentsFile}`);
  });

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      log.error(`port ${PORT} is already in use. Run ./stop.sh or set PORT to a free port.`);
      process.exit(1);
    }
    log.error(err.message);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`${signal} received, flushing sessions…`);
    try {
      terminals.disposeAll();
      await shutdownMcp();
      await manager.shutdown();
      await subAgentManager.shutdown();
      await acpAgentManager.shutdown();
      await contextRunManager.shutdown();
      await memoryAgentManager.shutdown();
      await teamChatManager.shutdown();
      await scheduleManager.shutdown();
      await channelManager.shutdown();
      await voiceManager.shutdown();
      await db.close();
    } catch (err) {
      log.error(`shutdown error: ${(err as Error).message}`);
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("unhandledRejection", (reason) => log.error(`unhandled rejection: ${String(reason)}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
