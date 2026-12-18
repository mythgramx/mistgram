import { Router } from "express";
import { acpAgentManager } from "../../acpclient/manager.ts";
import { ACP_PRESETS, findPreset } from "../../acpclient/presets.ts";
import { deleteAcpAgent, getAcpAgent, saveAcpAgent, updateAcpAgent } from "../../acpclient/store.ts";
import { datadir } from "../../datadir/index.ts";
import { db } from "../../db/index.ts";
import { streamSession } from "../sse.ts";

export const acpAgentsRouter = Router();

/** The UI sends args as an array, a JSON array, or one argument per line. */
function parseArgs(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((value) => String(value));
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return [];
    if (text.startsWith("[")) {
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) return parsed.map((value) => String(value));
      } catch {
        // fall through to line splitting
      }
    }
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }
  return [];
}

/** The UI sends env as an object or as `NAME=value` lines. */
function parseEnv(raw: unknown): Record<string, string> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (value === null || value === undefined) continue;
      env[key] = String(value);
    }
    return env;
  }
  if (typeof raw === "string") {
    const env: Record<string, string> = {};
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const index = trimmed.indexOf("=");
      if (index <= 0) continue;
      env[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
    }
    return env;
  }
  return {};
}

function bodyOf(req: { body?: unknown }): Record<string, unknown> {
  return req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
}

async function viewOf(id: string) {
  const agents = await acpAgentManager.list();
  return agents.find((agent) => agent.id === id) ?? null;
}

acpAgentsRouter.get("/presets", (_req, res) => {
  res.json({ presets: ACP_PRESETS });
});

acpAgentsRouter.get("/runs", async (req, res, next) => {
  try {
    const sessionId = typeof req.query.session === "string" ? req.query.session : "";
    res.json({ runs: sessionId ? await acpAgentManager.listBySession(sessionId) : [] });
  } catch (err) {
    next(err);
  }
});

acpAgentsRouter.get("/runs/:runId", async (req, res, next) => {
  try {
    const snapshot = await acpAgentManager.snapshot(req.params.runId);
    if (!snapshot) return res.status(404).json({ error: "ACP run not found" });
    res.json(snapshot);
  } catch (err) {
    next(err);
  }
});

acpAgentsRouter.get("/runs/:runId/events", async (req, res, next) => {
  try {
    const run = await acpAgentManager.getOrLoad(req.params.runId);
    if (!run) return res.status(404).json({ error: "ACP run not found" });
    await streamSession(req, res, run, (after) =>
      db.all<{ seq: number; type: string; data: string; ts: number }>(
        "SELECT seq, type, data, ts FROM acp_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT 50000",
        [run.id, after],
      ),
    );
  } catch (err) {
    next(err);
  }
});

acpAgentsRouter.post("/runs/:runId/abort", async (req, res, next) => {
  try {
    res.json({ ok: await acpAgentManager.abort(req.params.runId) });
  } catch (err) {
    next(err);
  }
});

acpAgentsRouter.post("/presets/:presetId/connect", async (req, res, next) => {
  try {
    const preset = findPreset(req.params.presetId);
    if (!preset) return res.status(404).json({ error: "Unknown ACP preset" });
    const record = await saveAcpAgent({
      name: preset.name,
      command: preset.command,
      args: preset.args,
      website: preset.website,
      logoUrl: preset.logoUrl,
      description: preset.description,
      presetId: preset.id,
    });
    try {
      await acpAgentManager.connect(record.id);
    } catch (err) {
      return res.status(400).json({
        error: `${preset.name} was saved but could not start: ${(err as Error).message}`,
        agent: await viewOf(record.id),
      });
    }
    res.json({ agent: await viewOf(record.id), preset });
  } catch (err) {
    next(err);
  }
});

acpAgentsRouter.get("/", async (_req, res, next) => {
  try {
    const agents = await acpAgentManager.list();
    res.json({
      agents,
      presets: ACP_PRESETS,
      counts: {
        total: agents.length,
        connected: agents.filter((agent) => agent.connected).length,
        presets: ACP_PRESETS.length,
      },
      storeFile: datadir.databaseFile,
    });
  } catch (err) {
    next(err);
  }
});

acpAgentsRouter.post("/", async (req, res, next) => {
  try {
    const body = bodyOf(req);
    const record = await saveAcpAgent({
      name: String(body.name ?? ""),
      command: String(body.command ?? ""),
      args: parseArgs(body.args),
      env: parseEnv(body.env),
      cwd: body.cwd ? String(body.cwd) : null,
      website: body.website ? String(body.website) : null,
      logoUrl: body.logoUrl ? String(body.logoUrl) : null,
      description: body.description ? String(body.description) : null,
      presetId: body.presetId ? String(body.presetId) : null,
    });
    try {
      await acpAgentManager.connect(record.id);
    } catch (err) {
      return res.status(400).json({
        error: `${record.name} was saved but could not start: ${(err as Error).message}`,
        agent: await viewOf(record.id),
      });
    }
    res.json({ agent: await viewOf(record.id) });
  } catch (err) {
    next(err);
  }
});

acpAgentsRouter.get("/:id", async (req, res, next) => {
  try {
    const agent = await viewOf(req.params.id);
    if (!agent) return res.status(404).json({ error: "ACP agent not found" });
    res.json({ agent });
  } catch (err) {
    next(err);
  }
});

acpAgentsRouter.patch("/:id", async (req, res, next) => {
  try {
    const current = await getAcpAgent(req.params.id);
    if (!current) return res.status(404).json({ error: "ACP agent not found" });
    const body = bodyOf(req);
    await acpAgentManager.disconnect(current.id);
    const record = await updateAcpAgent(current.id, {
      name: body.name === undefined ? undefined : String(body.name),
      command: body.command === undefined ? undefined : String(body.command),
      args: body.args === undefined ? undefined : parseArgs(body.args),
      env: body.env === undefined ? undefined : parseEnv(body.env),
      cwd: body.cwd === undefined ? undefined : body.cwd ? String(body.cwd) : null,
      website: body.website === undefined ? undefined : body.website ? String(body.website) : null,
      logoUrl: body.logoUrl === undefined ? undefined : body.logoUrl ? String(body.logoUrl) : null,
      description: body.description === undefined ? undefined : body.description ? String(body.description) : null,
    });
    let connectError: string | null = null;
    try {
      await acpAgentManager.connect(record.id);
    } catch (err) {
      connectError = (err as Error).message;
    }
    res.json({ agent: await viewOf(record.id), error: connectError });
  } catch (err) {
    next(err);
  }
});

acpAgentsRouter.delete("/:id", async (req, res, next) => {
  try {
    const agent = await getAcpAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: "ACP agent not found" });
    await acpAgentManager.remove(agent.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

acpAgentsRouter.post("/:id/connect", async (req, res, next) => {
  try {
    const agent = await getAcpAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: "ACP agent not found" });
    await acpAgentManager.connect(agent.id);
    res.json({ agent: await viewOf(agent.id) });
  } catch (err) {
    next(err);
  }
});

acpAgentsRouter.post("/:id/disconnect", async (req, res, next) => {
  try {
    const agent = await getAcpAgent(req.params.id);
    if (!agent) return res.status(404).json({ error: "ACP agent not found" });
    await acpAgentManager.disconnect(agent.id);
    res.json({ agent: await viewOf(agent.id) });
  } catch (err) {
    next(err);
  }
});
