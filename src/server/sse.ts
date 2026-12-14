import type { Response, Request } from "express";
import type { StoredEvent } from "../session/events.ts";
import { repo } from "../db/repo.ts";

export interface StreamableSession {
  id: string;
  seq: number;
  persistedSeq: number;
  pending: StoredEvent[];
  subscribe(fn: (row: StoredEvent) => void): () => void;
}

/**
 * SSE endpoint for one session (or sub-agent run).
 *
 * - Replays everything after `after` (query or Last-Event-ID) from SQLite plus the RAM tail.
 * - Subscribes before reading so no event can slip through the gap.
 * - If the client is behind a merged/persisted window, it receives a `reset` event and must
 *   re-fetch the snapshot, guaranteeing no gaps and no duplicates.
 */
export async function streamSession(
  req: Request,
  res: Response,
  session: StreamableSession,
  replay?: (after: number) => Promise<StoredEvent[]>,
) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 1000\n\n");

  const requested = Number(req.query.after ?? req.headers["last-event-id"] ?? 0) || 0;
  let maxSent = requested;
  let replaying = true;
  let buffer: StoredEvent[] = [];
  let closed = false;

  const write = (row: StoredEvent) => {
    if (closed || row.seq <= maxSent) return;
    maxSent = row.seq;
    res.write(`id: ${row.seq}\ndata: ${JSON.stringify(row)}\n\n`);
  };

  const unsubscribe = session.subscribe((row) => {
    if (replaying) buffer.push(row);
    else write(row);
  });

  if (requested > 0 && requested < session.persistedSeq) {
    unsubscribe();
    res.write(`event: reset\ndata: ${JSON.stringify({ lastSeq: session.seq })}\n\n`);
    res.end();
    return;
  }

  try {
    const persisted = replay
      ? await replay(requested)
      : await repo.getEvents(session.id, requested, 50_000);
    for (const row of persisted) write(row);
    for (const row of session.pending) write(row);
  } catch {
    // A read failure must not kill the live stream; the client will still get new events.
  }

  replaying = false;
  for (const row of buffer) write(row);
  buffer = [];

  res.write(`event: ready\ndata: ${JSON.stringify({ lastSeq: maxSent })}\n\n`);

  const heartbeat = setInterval(() => {
    if (!closed) res.write(": ping\n\n");
  }, 15_000);
  heartbeat.unref?.();

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
  };
  req.on("close", cleanup);
  res.on("close", cleanup);
  res.on("error", cleanup);
}
