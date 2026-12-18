import { Router } from "express";
import { voiceManager } from "../../voice/index.ts";

export const voiceRouter = Router();

/** Status, settings, downloaded voices and the catalogue in one request. */
voiceRouter.get("/", async (req, res, next) => {
  try {
    const view = await voiceManager.view();
    if (req.query.catalog === "refresh") {
      const catalog = await voiceManager.catalog(true);
      view.catalog = {
        entries: catalog.entries,
        fetchedAt: catalog.fetchedAt,
        source: catalog.source,
        error: catalog.error,
      };
    }
    res.json(view);
  } catch (err) {
    next(err);
  }
});

voiceRouter.post("/install", (_req, res, next) => {
  try {
    res.status(202).json(voiceManager.install());
  } catch (err) {
    next(err);
  }
});

voiceRouter.post("/uninstall", async (_req, res, next) => {
  try {
    await voiceManager.uninstall();
    res.json(await voiceManager.view());
  } catch (err) {
    next(err);
  }
});

voiceRouter.post("/start", async (_req, res, next) => {
  try {
    const state = await voiceManager.startServer();
    res.json({ server: state, status: (await voiceManager.status()).server });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

voiceRouter.post("/stop", async (_req, res, next) => {
  try {
    await voiceManager.stopServer();
    res.json({ status: await voiceManager.status() });
  } catch (err) {
    next(err);
  }
});

voiceRouter.post("/restart", async (_req, res, next) => {
  try {
    const state = await voiceManager.restartServer();
    res.json({ server: state, status: (await voiceManager.status()).server });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

voiceRouter.put("/settings", async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const settings = await voiceManager.updateSettings(body);
    res.json({ settings, status: await voiceManager.status() });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

voiceRouter.post("/voices/download", async (req, res, next) => {
  try {
    const voice = String((req.body ?? {}).voice ?? "").trim();
    if (!voice) return res.status(400).json({ error: "voice is required." });
    const downloaded = await voiceManager.downloadVoice(voice);
    res.json({ voice: downloaded, voices: await voiceManager.voices(), view: await voiceManager.view() });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

voiceRouter.delete("/voices/:id", async (req, res, next) => {
  try {
    const result = await voiceManager.deleteVoice(req.params.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

voiceRouter.post("/preview", async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as { text?: string; voice?: string };
    const clip = await voiceManager.preview({ text: body.text, voice: body.voice ?? null });
    res.json(clip);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/** Generated clips. `sendFile` answers Range requests, which the chat player needs to seek. */
voiceRouter.get("/audio/:file", (req, res) => {
  const path = voiceManager.audioPath(req.params.file);
  if (!path) return res.status(404).json({ error: "Audio not found." });
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.sendFile(path);
});
