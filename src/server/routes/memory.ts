import { Router } from "express";
import {
  createMemory,
  deleteMemory,
  getMemoryStoreView,
  readMemory,
  updateMemory,
} from "../../memory/index.ts";
import { db } from "../../db/index.ts";
import { streamSession } from "../sse.ts";
import { memoryAgentManager } from "../../memory/agent/manager.ts";

export const memoryRouter = Router();

function sendError(res: import("express").Response, err: unknown) {
  const message = (err as Error).message || "Memory request failed.";
  res.status(/not found/i.test(message) ? 404 : 400).json({ error: message });
}

// ---- background memory agent ------------------------------------------

memoryRouter.get("/agent/status", async (req, res, next) => {
  try {
    const sessionId = typeof req.query.session === "string" ? req.query.session : "";
    if (!sessionId) return res.status(400).json({ error: "session is required." });
    res.json(await memoryAgentManager.status(sessionId));
  } catch (err) {
    next(err);
  }
});

memoryRouter.post("/agent/run", async (req, res, next) => {
  try {
    const sessionId = typeof req.body?.session === "string" ? req.body.session.trim() : "";
    if (!sessionId) return res.status(400).json({ error: "session is required." });
    const run = await memoryAgentManager.runForSession(sessionId, "manual");
    res.json({ run: run ? run.snapshot() : null, status: await memoryAgentManager.status(sessionId) });
  } catch (err) {
    next(err);
  }
});

memoryRouter.get("/agent/runs/:runId", async (req, res, next) => {
  try {
    const snapshot = await memoryAgentManager.snapshot(req.params.runId);
    if (!snapshot) return res.status(404).json({ error: "Memory run not found" });
    res.json(snapshot);
  } catch (err) {
    next(err);
  }
});

memoryRouter.get("/agent/runs/:runId/events", async (req, res, next) => {
  try {
    const run = await memoryAgentManager.getOrLoad(req.params.runId);
    if (!run) return res.status(404).json({ error: "Memory run not found" });
    await streamSession(req, res, run, (after) =>
      db.all<{ seq: number; type: string; data: string; ts: number }>(
        "SELECT seq, type, data, ts FROM memory_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT 50000",
        [run.id, after],
      ),
    );
  } catch (err) {
    next(err);
  }
});

memoryRouter.post("/agent/runs/:runId/abort", async (req, res, next) => {
  try {
    res.json({ ok: await memoryAgentManager.abort(req.params.runId) });
  } catch (err) {
    next(err);
  }
});

// ---- memory files -----------------------------------------------------

memoryRouter.get("/", async (_req, res, next) => {
  try {
    res.json(await getMemoryStoreView());
  } catch (err) {
    next(err);
  }
});

memoryRouter.post("/", async (req, res) => {
  try {
    const body = req.body ?? {};
    const memory = await createMemory({
      filename: body.filename ?? body.name,
      description: body.description,
      content: body.content,
      sendWithFirstRequest: body.sendWithFirstRequest,
    });
    res.status(201).json({ memory, ...(await getMemoryStoreView()) });
  } catch (err) {
    sendError(res, err);
  }
});

memoryRouter.get("/:id", async (req, res) => {
  try {
    res.json(await readMemory(req.params.id));
  } catch (err) {
    sendError(res, err);
  }
});

memoryRouter.patch("/:id", async (req, res) => {
  try {
    const body = req.body ?? {};
    const memory = await updateMemory(req.params.id, {
      filename: body.filename,
      description: body.description,
      content: body.content,
      sendWithFirstRequest: body.sendWithFirstRequest,
    });
    res.json({ memory, ...(await getMemoryStoreView()) });
  } catch (err) {
    sendError(res, err);
  }
});

memoryRouter.delete("/:id", async (req, res) => {
  try {
    await deleteMemory(req.params.id);
    res.json({ ...(await getMemoryStoreView()), deleted: true });
  } catch (err) {
    sendError(res, err);
  }
});
