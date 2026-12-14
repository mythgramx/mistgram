import { Router } from "express";
import { db } from "../../db/index.ts";
import { streamSession } from "../sse.ts";
import { subAgentManager } from "../../subagents/manager.ts";
import {
  createSubAgent,
  deleteSubAgent,
  getSubAgent,
  listSubAgents,
  readSubAgentPrompt,
  subAgentsDir,
  subAgentsRegistryFile,
  updateSubAgent,
} from "../../subagents/store.ts";
import { assignableTools } from "../../subagents/tools.ts";

export const subAgentsRouter = Router();

function validateTools(raw: unknown, fallback?: string[]): string[] {
  const assignable = new Set(assignableTools().map((tool) => tool.name));
  if (raw === undefined) return fallback ?? [...assignable];
  if (!Array.isArray(raw)) throw new Error("tools must be an array of tool names.");
  const selected = raw.map((value) => String(value ?? "").trim()).filter((value) => assignable.has(value));
  return [...new Set(selected)];
}

subAgentsRouter.get("/tools", (_req, res) => {
  res.json({ tools: assignableTools() });
});

subAgentsRouter.get("/runs", async (req, res, next) => {
  try {
    const sessionId = typeof req.query.session === "string" ? req.query.session : "";
    res.json({ runs: sessionId ? await subAgentManager.listBySession(sessionId) : [] });
  } catch (err) {
    next(err);
  }
});

subAgentsRouter.get("/runs/:runId", async (req, res, next) => {
  try {
    const snapshot = await subAgentManager.snapshot(req.params.runId);
    if (!snapshot) return res.status(404).json({ error: "Sub-agent run not found" });
    res.json(snapshot);
  } catch (err) {
    next(err);
  }
});

subAgentsRouter.get("/runs/:runId/events", async (req, res, next) => {
  try {
    const run = await subAgentManager.getOrLoad(req.params.runId);
    if (!run) return res.status(404).json({ error: "Sub-agent run not found" });
    await streamSession(req, res, run, (after) =>
      db.all<{ seq: number; type: string; data: string; ts: number }>(
        "SELECT seq, type, data, ts FROM sub_agent_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT 50000",
        [run.id, after],
      ),
    );
  } catch (err) {
    next(err);
  }
});

subAgentsRouter.post("/runs/:runId/abort", async (req, res, next) => {
  try {
    res.json({ ok: await subAgentManager.abort(req.params.runId) });
  } catch (err) {
    next(err);
  }
});

subAgentsRouter.get("/", async (_req, res, next) => {
  try {
    const subAgents = await listSubAgents();
    res.json({
      subAgents,
      dir: subAgentsDir(),
      registryFile: subAgentsRegistryFile(),
      count: subAgents.length,
    });
  } catch (err) {
    next(err);
  }
});

subAgentsRouter.post("/", async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const systemPrompt = body.systemPrompt ?? body.system_prompt ?? body.content;
    const agent = await createSubAgent({
      name: body.name,
      description: body.description,
      systemPrompt,
      tools: validateTools(body.tools),
    });
    res.status(201).json({ subAgent: agent, subAgents: await listSubAgents() });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

subAgentsRouter.get("/:name", async (req, res, next) => {
  try {
    const agent = await getSubAgent(req.params.name);
    res.json({ subAgent: agent, systemPrompt: await readSubAgentPrompt(agent.name) });
  } catch (err) {
    if (/was not found/.test((err as Error).message)) return res.status(404).json({ error: (err as Error).message });
    next(err);
  }
});

subAgentsRouter.patch("/:name", async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const agent = await updateSubAgent(req.params.name, {
      description: body.description,
      systemPrompt: body.systemPrompt ?? body.system_prompt ?? body.content,
      tools: body.tools === undefined ? undefined : validateTools(body.tools),
      newName: body.newName,
    });
    res.json({ subAgent: agent, subAgents: await listSubAgents() });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

subAgentsRouter.delete("/:name", async (req, res, next) => {
  try {
    await deleteSubAgent(req.params.name);
    res.json({ deleted: true, subAgents: await listSubAgents() });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});
