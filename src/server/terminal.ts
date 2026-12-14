import type { IncomingMessage } from "node:http";
import { isAbsolute, resolve } from "node:path";
import { statSync } from "node:fs";
import type { WebSocket } from "ws";
import { datadir } from "../datadir/index.ts";
import { terminals, type TerminalSession } from "../terminal/index.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("terminal-ws");
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function numeric(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function resolveCwd(requested: string | null): string {
  if (requested && isAbsolute(requested)) {
    try {
      if (statSync(requested).isDirectory()) return resolve(requested);
    } catch {
      /* fall through */
    }
  }
  return datadir.defaultWorkspace;
}

function send(ws: WebSocket, message: unknown): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
}

export function handleTerminalSocket(ws: WebSocket, req: IncomingMessage): void {
  let url: URL;
  try {
    url = new URL(req.url ?? "/", "http://localhost");
  } catch {
    ws.close();
    return;
  }

  const requestedId = url.searchParams.get("id") ?? "";
  const id = ID_PATTERN.test(requestedId) ? requestedId : `t${Date.now().toString(36)}`;
  const cwd = resolveCwd(url.searchParams.get("cwd"));
  const cols = numeric(url.searchParams.get("cols"), 100);
  const rows = numeric(url.searchParams.get("rows"), 30);

  let session: TerminalSession;
  try {
    session = terminals.get(id, { cwd, cols, rows });
  } catch (err) {
    log.error(`failed to start terminal ${id}: ${(err as Error).message}`);
    send(ws, { type: "error", message: (err as Error).message });
    ws.close();
    return;
  }

  let pending = "";
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    flushTimer = null;
    if (!pending) return;
    const data = pending;
    pending = "";
    // Drop output under a flood instead of growing the socket's memory without bound.
    if (ws.bufferedAmount > 2 * 1024 * 1024) return;
    send(ws, { type: "output", data });
  };
  const queueOutput = (data: string) => {
    pending += data;
    if (pending.length > 512 * 1024) pending = pending.slice(-512 * 1024);
    if (!flushTimer) flushTimer = setTimeout(flush, 8);
  };

  const detach = session.attach(queueOutput, (code) => {
    flush();
    send(ws, { type: "exit", code });
  });

  send(ws, {
    type: "ready",
    id,
    shell: session.shell,
    cwd: session.cwd,
    cols,
    rows,
  });

  ws.on("message", (raw) => {
    let message: { type?: unknown; data?: unknown; cols?: unknown; rows?: unknown };
    try {
      message = JSON.parse(raw.toString()) as typeof message;
    } catch {
      return;
    }
    if (!message || typeof message.type !== "string") return;
    if (message.type === "input" && typeof message.data === "string") {
      session.write(message.data);
      return;
    }
    if (message.type === "resize") {
      if (typeof message.cols === "number" && typeof message.rows === "number") {
        session.resize(message.cols, message.rows);
      }
      return;
    }
    if (message.type === "restart") {
      pending = "";
      session.restart();
      send(ws, {
        type: "ready",
        id,
        shell: session.shell,
        cwd: session.cwd,
        cols,
        rows,
        restarted: true,
      });
      return;
    }
    if (message.type === "ping") send(ws, { type: "pong" });
  });

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
    detach();
  };
  ws.on("close", cleanup);
  ws.on("error", cleanup);
}
