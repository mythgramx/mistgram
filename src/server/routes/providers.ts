import { Router } from "express";
import { repo } from "../../db/repo.ts";
import {
  addManualModel,
  getModels,
  listProviderSummaries,
  refreshModels,
  removeManualModel,
  resolveProvider,
  saveProviderConfig,
} from "../../providers/service.ts";
import { getProviderDef } from "../../providers/registry.ts";

export const providersRouter = Router();

/** Accept a number or a "128k" / "1m" string; reject anything else. */
function parseTokenLimit(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.round(value);
  if (typeof value !== "string") return null;
  const match = value.trim().toLowerCase().match(/^([\d.]+)\s*([km])?$/);
  if (!match) return null;
  const n = Number(match[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = match[2];
  return Math.round(n * (unit === "k" ? 1_000 : unit === "m" ? 1_000_000 : 1));
}

/** undefined = leave unchanged, null = clear, object = replace with string values. */
function sanitizeHeaders(input: unknown): Record<string, string> | null | undefined {
  if (input === undefined) return undefined;
  if (input === null) return null;
  if (typeof input !== "object" || Array.isArray(input)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (key.trim() && typeof value === "string") out[key.trim()] = value;
  }
  return out;
}

providersRouter.get("/", async (_req, res, next) => {
  try {
    res.json({ providers: await listProviderSummaries() });
  } catch (err) {
    next(err);
  }
});

providersRouter.post("/", async (req, res, next) => {
  try {
    const { name, baseUrl, apiKey, modelsUrl, kind, headers, reasoningEnabled, reasoningEffort } = req.body ?? {};
    if (!name || !baseUrl) return res.status(400).json({ error: "name and baseUrl are required" });
    const id = await saveProviderConfig({
      name,
      baseUrl,
      apiKey: apiKey ?? null,
      modelsUrl: modelsUrl ?? null,
      kind,
      isCustom: true,
      headers: sanitizeHeaders(headers),
      reasoningEnabled: typeof reasoningEnabled === "boolean" ? reasoningEnabled : false,
      reasoningEffort: typeof reasoningEffort === "string" ? reasoningEffort : null,
    });
    res.status(201).json({ id, provider: (await listProviderSummaries()).find((p) => p.id === id) });
  } catch (err) {
    next(err);
  }
});

providersRouter.patch("/:id", async (req, res, next) => {
  try {
    const def = getProviderDef(req.params.id);
    const existing = await repo.getProvider(req.params.id);
    if (!def && !existing) return res.status(404).json({ error: "Provider not found" });
    const { name, baseUrl, apiKey, modelsUrl, kind, enabled, headers, reasoningEnabled, reasoningEffort } = req.body ?? {};
    await saveProviderConfig({
      id: req.params.id,
      name: name ?? existing?.name ?? def?.name ?? req.params.id,
      baseUrl: baseUrl ?? existing?.base_url ?? def?.baseUrl ?? "",
      apiKey: apiKey === undefined ? undefined : apiKey,
      modelsUrl: modelsUrl === undefined ? null : modelsUrl,
      kind: kind ?? existing?.kind ?? def?.kind,
      isCustom: existing ? existing.is_custom === 1 : false,
      enabled,
      headers: sanitizeHeaders(headers),
      reasoningEnabled: typeof reasoningEnabled === "boolean" ? reasoningEnabled : undefined,
      reasoningEffort: typeof reasoningEffort === "string" || reasoningEffort === null ? reasoningEffort : undefined,
    });
    if (enabled !== undefined && existing) {
      await repo.setProviderEnabled(req.params.id, Boolean(enabled));
    }
    res.json({ ok: true, providers: await listProviderSummaries() });
  } catch (err) {
    next(err);
  }
});

providersRouter.delete("/:id", async (req, res, next) => {
  try {
    const existing = await repo.getProvider(req.params.id);
    if (!existing) return res.status(404).json({ error: "Provider not found" });
    if (existing.is_custom !== 1) return res.status(400).json({ error: "Built-in providers cannot be deleted. Clear their key instead." });
    await repo.deleteProvider(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

providersRouter.get("/:id/models", async (req, res, next) => {
  try {
    await resolveProvider(req.params.id);
    const models = req.query.refresh === "1" ? await refreshModels(req.params.id) : await getModels(req.params.id);
    res.json({ models });
  } catch (err) {
    next(err);
  }
});

providersRouter.post("/:id/models", async (req, res, next) => {
  try {
    await resolveProvider(req.params.id);
    const body = req.body ?? {};
    const entries = Array.isArray(body.models) ? body.models : [body];
    if (!entries.length) return res.status(400).json({ error: "At least one model is required" });
    const parsed: { id: string; name?: string | null; contextWindow: number; maxOutput: number; vision: boolean }[] = [];
    for (const [index, entry] of entries.entries()) {
      const modelId = typeof entry?.modelId === "string" ? entry.modelId.trim() : "";
      if (!modelId) return res.status(400).json({ error: `models[${index}].modelId is required` });
      const contextWindow = parseTokenLimit(entry?.contextWindow);
      if (!contextWindow) return res.status(400).json({ error: `models[${index}].contextWindow is required (e.g. 128k or 1m)` });
      const maxOutput = parseTokenLimit(entry?.maxOutput);
      if (!maxOutput) return res.status(400).json({ error: `models[${index}].maxOutput is required (e.g. 8k)` });
      if (typeof entry?.vision !== "boolean") return res.status(400).json({ error: `models[${index}].vision must be true or false` });
      parsed.push({
        id: modelId,
        name: typeof entry?.name === "string" ? entry.name : null,
        contextWindow,
        maxOutput,
        vision: entry.vision,
      });
    }
    let models = await getModels(req.params.id);
    for (const model of parsed) models = await addManualModel(req.params.id, model);
    res.status(201).json({ models });
  } catch (err) {
    next(err);
  }
});

providersRouter.delete("/:id/models", async (req, res, next) => {
  try {
    const modelId = typeof req.query.modelId === "string" ? req.query.modelId : "";
    if (!modelId) return res.status(400).json({ error: "modelId is required" });
    const models = await removeManualModel(req.params.id, modelId);
    res.json({ models });
  } catch (err) {
    next(err);
  }
});

providersRouter.post("/:id/models/refresh", async (req, res, next) => {
  try {
    const models = await refreshModels(req.params.id);
    res.json({ models });
  } catch (err) {
    next(err);
  }
});

providersRouter.post("/:id/models/override", async (req, res, next) => {
  try {
    const { modelId, contextWindow, vision, maxOutput } = req.body ?? {};
    if (!modelId) return res.status(400).json({ error: "modelId is required" });
    await repo.setModelOverride(req.params.id, modelId, {
      contextWindow: parseTokenLimit(contextWindow),
      vision: typeof vision === "boolean" ? vision : null,
      maxOutput: parseTokenLimit(maxOutput),
    });
    res.json({ models: await getModels(req.params.id) });
  } catch (err) {
    next(err);
  }
});

providersRouter.get("/:id/config", async (req, res, next) => {
  try {
    const cfg = await resolveProvider(req.params.id);
    res.json({ ...cfg, apiKey: undefined, hasKey: Boolean(cfg.apiKey) });
  } catch (err) {
    next(err);
  }
});
