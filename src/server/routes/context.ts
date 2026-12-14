import { Router } from "express";
import { db } from "../../db/index.ts";
import { streamSession } from "../sse.ts";
import { contextRunManager } from "../../context/compact/manager.ts";

export const contextRouter = Router();

contextRouter.get("/runs", async (req, res, next) => {
  try {
    const sessionId = typeof req.query.session === "string" ? req.query.session : "";
    res.json({ runs: sessionId ? await contextRunManager.listBySession(sessionId) : [] });
  } catch (err) {
    next(err);
  }
});

contextRouter.get("/runs/:runId", async (req, res, next) => {
  try {
    const snapshot = await contextRunManager.snapshot(req.params.runId);
    if (!snapshot) return res.status(404).json({ error: "Context run not found" });
    res.json(snapshot);
  } catch (err) {
    next(err);
  }
});

contextRouter.get("/runs/:runId/events", async (req, res, next) => {
  try {
    const run = await contextRunManager.getOrLoad(req.params.runId);
    if (!run) return res.status(404).json({ error: "Context run not found" });
    await streamSession(req, res, run, (after) =>
      db.all<{ seq: number; type: string; data: string; ts: number }>(
        "SELECT seq, type, data, ts FROM context_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT 50000",
        [run.id, after],
      ),
    );
  } catch (err) {
    next(err);
  }
});

contextRouter.post("/runs/:runId/abort", async (req, res, next) => {
  try {
    res.json({ ok: await contextRunManager.abort(req.params.runId) });
  } catch (err) {
    next(err);
  }
});
