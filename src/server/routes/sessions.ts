import { Router } from "express";
import { manager } from "../../session/manager.ts";
import { streamSession } from "../sse.ts";
import { repo } from "../../db/repo.ts";
import { ensureDir } from "../fsutil.ts";
import type { Attachment } from "../../session/events.ts";

export const sessionsRouter = Router();

sessionsRouter.get("/", async (_req, res) => {
  res.json({ sessions: await manager.list() });
});

sessionsRouter.post("/", async (req, res, next) => {
  try {
    const { workspace, providerId, modelId, customAgent, title } = req.body ?? {};
    const defaultWorkspace = (await repo.getSetting("default_workspace")) ?? process.cwd();
    const ws = typeof workspace === "string" && workspace.trim() ? workspace.trim() : defaultWorkspace;
    const session = await manager.create({
      workspace: ws,
      providerId: providerId ?? null,
      modelId: modelId ?? null,
      customAgent: customAgent ?? null,
      title,
    });
    res.status(201).json({ session: session.snapshot() });
  } catch (err) {
    next(err);
  }
});

sessionsRouter.post("/import", async (req, res) => {
  try {
    res.status(201).json({ session: await manager.importSession(req.body) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

sessionsRouter.get("/:id/export", async (req, res, next) => {
  try {
    res.json(await manager.exportSession(req.params.id));
  } catch (err) {
    if ((err as Error).message === "Session not found.") return res.status(404).json({ error: "Session not found" });
    next(err);
  }
});

sessionsRouter.post("/:id/clear", async (req, res) => {
  try {
    res.json(await manager.clear(req.params.id, req.body ?? {}));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

sessionsRouter.post("/:id/archive", async (req, res, next) => {
  try {
    const session = await manager.setArchived(req.params.id, true);
    if (!session) return res.status(404).json({ error: "Session not found" });
    res.json({ session });
  } catch (err) {
    next(err);
  }
});

sessionsRouter.post("/:id/unarchive", async (req, res, next) => {
  try {
    const session = await manager.setArchived(req.params.id, false);
    if (!session) return res.status(404).json({ error: "Session not found" });
    res.json({ session });
  } catch (err) {
    next(err);
  }
});

sessionsRouter.get("/:id", async (req, res, next) => {
  try {
    const snapshot = await manager.snapshot(req.params.id);
    if (!snapshot) return res.status(404).json({ error: "Session not found" });
    res.json(snapshot);
  } catch (err) {
    next(err);
  }
});

sessionsRouter.get("/:id/events", async (req, res, next) => {
  try {
    const session = await manager.getOrLoad(req.params.id);
    if (!session) return res.status(404).json({ error: "Session not found" });
    await streamSession(req, res, session);
  } catch (err) {
    next(err);
  }
});

sessionsRouter.post("/:id/messages", async (req, res, next) => {
  try {
    const { text, attachments } = req.body ?? {};
    if (typeof text !== "string" || !text.trim()) return res.status(400).json({ error: "text is required" });
    const session = await manager.getOrLoad(req.params.id);
    if (!session) return res.status(404).json({ error: "Session not found" });
    for (const a of (attachments ?? []) as Attachment[]) {
      if (a?.path && !a.isDirectory) await ensureDir(a.path.replace(/[\\/][^\\/]*$/, ""));
    }
    const result = await manager.start(req.params.id, text, (attachments ?? []) as Attachment[]);
    res.json({ ok: true, ...result });
  } catch (err) {
    next(err);
  }
});

sessionsRouter.post("/:id/abort", async (req, res, next) => {
  try {
    const ok = await manager.abort(req.params.id);
    res.json({ ok });
  } catch (err) {
    next(err);
  }
});

sessionsRouter.delete("/:id/queue/:queueId", async (req, res, next) => {
  try {
    const ok = await manager.removeQueued(req.params.id, req.params.queueId);
    res.json({ ok });
  } catch (err) {
    if ((err as Error).message === "Session not found.") return res.status(404).json({ error: "Session not found" });
    next(err);
  }
});

sessionsRouter.post("/:id/retry", async (req, res) => {
  try {
    res.json(await manager.retry(req.params.id));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

sessionsRouter.post("/:id/fork", async (req, res, next) => {
  try {
    res.status(201).json({ session: await manager.fork(req.params.id) });
  } catch (err) {
    next(err);
  }
});

sessionsRouter.patch("/:id", async (req, res, next) => {
  try {
    const { title, workspace, providerId, modelId, customAgent } = req.body ?? {};
    const snapshot = await manager.update(req.params.id, { title, workspace, providerId, modelId, customAgent });
    if (!snapshot) return res.status(404).json({ error: "Session not found" });
    res.json({ session: snapshot });
  } catch (err) {
    next(err);
  }
});

sessionsRouter.delete("/:id", async (req, res, next) => {
  try {
    await manager.delete(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
