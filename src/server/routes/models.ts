import { Router } from "express";
import { repo } from "../../db/repo.ts";
import { getModels, listProviderSummaries, refreshModels } from "../../providers/service.ts";

export const modelsRouter = Router();

modelsRouter.get("/", async (req, res, next) => {
  try {
    const providerId = typeof req.query.provider === "string" ? req.query.provider : null;
    if (providerId) return res.json({ models: await getModels(providerId) });
    const providers = await listProviderSummaries();
    const withModels = await Promise.all(
      providers.map(async (p) => ({ provider: { id: p.id, name: p.name, isCustom: p.isCustom }, models: await getModels(p.id) })),
    );
    res.json({ providers: withModels });
  } catch (err) {
    next(err);
  }
});

/** Global model search across every provider that has cached models. */
modelsRouter.get("/search", async (req, res, next) => {
  try {
    const q = String(req.query.q ?? "").trim();
    if (!q) return res.json({ results: [] });
    const rows = await repo.searchModels(q, 80);
    res.json({
      results: rows.map((r) => ({
        providerId: r.provider_id,
        id: r.model_id,
        name: r.display_name ?? r.model_id,
        contextWindow: r.context_window,
        inputPrice: r.input_price,
        outputPrice: r.output_price,
        vision: r.vision === null ? null : r.vision === 1,
        reasoning: r.reasoning === null ? null : r.reasoning === 1,
      })),
    });
  } catch (err) {
    next(err);
  }
});

modelsRouter.post("/refresh-all", async (_req, res, next) => {
  try {
    const providers = (await listProviderSummaries()).filter((p) => p.hasKey || p.local);
    const results: { id: string; ok: boolean; count?: number; error?: string }[] = [];
    for (const p of providers) {
      try {
        const models = await refreshModels(p.id);
        results.push({ id: p.id, ok: true, count: models.length });
      } catch (err) {
        results.push({ id: p.id, ok: false, error: (err as Error).message });
      }
    }
    res.json({ results });
  } catch (err) {
    next(err);
  }
});
