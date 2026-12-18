import { Router } from "express";
import { datadir } from "../../datadir/index.ts";
import { scheduleManager } from "../../schedules/manager.ts";
import { nextRuns } from "../../schedules/next.ts";
import { normalizeTrigger } from "../../schedules/types.ts";
import { systemTimeZone } from "../../schedules/cron.ts";

export const automationsRouter = Router();

function body(req: import("express").Request): Record<string, unknown> {
  const value = req.body;
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function defaultWorkspace(): string {
  return datadir.defaultWorkspace;
}

function timeZones(): string[] {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return [];
  }
}

automationsRouter.get("/", async (_req, res, next) => {
  try {
    const schedules = await scheduleManager.list();
    const counts = {
      total: schedules.length,
      enabled: schedules.filter((schedule) => schedule.enabled).length,
      paused: schedules.filter((schedule) => !schedule.enabled).length,
      normal: schedules.filter((schedule) => schedule.method === "normal").length,
      webhook: schedules.filter((schedule) => schedule.method === "webhook").length,
      running: schedules.filter((schedule) => schedule.activeRun).length,
    };
    const nextRun = schedules
      .filter((schedule) => schedule.enabled && schedule.nextRunAt != null)
      .sort((a, b) => (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0))[0];
    res.json({
      schedules,
      counts,
      timezone: systemTimeZone(),
      timezones: timeZones(),
      defaultWorkspace: defaultWorkspace(),
      nextRunAt: nextRun?.nextRunAt ?? null,
    });
  } catch (err) {
    next(err);
  }
});

/** Preview the next occurrences of a trigger while the editor is being filled in. */
automationsRouter.post("/preview", async (req, res) => {
  try {
    const input = body(req);
    const trigger = normalizeTrigger(input.trigger, Date.now());
    const count = Math.min(Math.max(Number(input.count) || 5, 1), 10);
    const runs = nextRuns(trigger, new Date(), Date.now(), count);
    res.json({ nextRuns: runs.map((date) => date.getTime()) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

automationsRouter.post("/", async (req, res) => {
  try {
    const schedule = await scheduleManager.create(req.body, defaultWorkspace());
    res.status(201).json({ schedule });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

automationsRouter.get("/:id", async (req, res, next) => {
  try {
    const result = await scheduleManager.get(req.params.id);
    if (!result) return res.status(404).json({ error: "Automation not found" });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

automationsRouter.patch("/:id", async (req, res) => {
  try {
    const schedule = await scheduleManager.update(req.params.id, req.body, defaultWorkspace());
    res.json({ schedule });
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not found/i.test(message) ? 404 : 400).json({ error: message });
  }
});

automationsRouter.delete("/:id", async (req, res, next) => {
  try {
    const removed = await scheduleManager.remove(req.params.id);
    if (!removed) return res.status(404).json({ error: "Automation not found" });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

automationsRouter.post("/:id/enable", async (req, res) => {
  try {
    res.json({ schedule: await scheduleManager.setEnabled(req.params.id, true) });
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not found/i.test(message) ? 404 : 400).json({ error: message });
  }
});

automationsRouter.post("/:id/disable", async (req, res) => {
  try {
    res.json({ schedule: await scheduleManager.setEnabled(req.params.id, false) });
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not found/i.test(message) ? 404 : 400).json({ error: message });
  }
});

automationsRouter.post("/:id/run", async (req, res) => {
  try {
    const run = await scheduleManager.runNow(req.params.id);
    res.status(202).json({ run });
  } catch (err) {
    const message = (err as Error).message;
    const status = /not found/i.test(message) ? 404 : /already running/i.test(message) ? 409 : 400;
    res.status(status).json({ error: message });
  }
});

automationsRouter.post("/:id/stop", async (req, res, next) => {
  try {
    const stopped = await scheduleManager.stop(req.params.id);
    res.json({ ok: true, stopped });
  } catch (err) {
    next(err);
  }
});

automationsRouter.post("/:id/duplicate", async (req, res) => {
  try {
    res.status(201).json({ schedule: await scheduleManager.duplicate(req.params.id) });
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not found/i.test(message) ? 404 : 400).json({ error: message });
  }
});

automationsRouter.post("/:id/rotate-secret", async (req, res) => {
  try {
    res.json({ schedule: await scheduleManager.rotateSecret(req.params.id) });
  } catch (err) {
    const message = (err as Error).message;
    res.status(/not found/i.test(message) ? 404 : 400).json({ error: message });
  }
});

automationsRouter.post("/:id/test", async (req, res) => {
  try {
    const run = await scheduleManager.testWebhook(req.params.id);
    res.status(202).json({ run });
  } catch (err) {
    const message = (err as Error).message;
    const status = /not found/i.test(message) ? 404 : /already running/i.test(message) ? 409 : 400;
    res.status(status).json({ error: message });
  }
});

automationsRouter.get("/:id/runs", async (req, res, next) => {
  try {
    const schedule = await scheduleManager.get(req.params.id);
    if (!schedule) return res.status(404).json({ error: "Automation not found" });
    const limit = Number(req.query.limit) || 50;
    res.json({ runs: await scheduleManager.runs(req.params.id, limit) });
  } catch (err) {
    next(err);
  }
});
