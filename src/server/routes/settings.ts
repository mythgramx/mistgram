import { Router } from "express";
import { repo } from "../../db/repo.ts";
import { datadir } from "../../datadir/index.ts";
import { getModels, listProviderSummaries } from "../../providers/service.ts";
import { syncAcpConfig } from "../../acp/store.ts";
import {
  CONTEXT_METHODS,
  DEFAULT_CONTEXT_SETTINGS,
  loadContextSettings,
  type ContextMethod,
} from "../../context/index.ts";
import { loadGenerativeUiSettings } from "../../generativeui/index.ts";
import { loadMemoryAgentSettings, normalizeMemoryAgentInterval } from "../../memory/agent/settings.ts";
import { memoryAgentManager } from "../../memory/agent/manager.ts";
import {
  DEFAULT_SCRAPE_PROVIDER,
  DEFAULT_SEARCH_PROVIDER,
  SEARCH_KEY_SETTINGS,
  SEARCH_PROVIDERS,
  SCRAPE_PROVIDERS,
  isScrapeProvider,
  isSearchProvider,
  searchConfigView,
} from "../../search/settings.ts";

export const settingsRouter = Router();

const DEFAULTS: Record<string, unknown> = {
  default_provider: null,
  default_model: null,
  default_workspace: datadir.defaultWorkspace,
  reasoning_effort: "default",
  temperature: null,
  pinned_sessions: [],
  context_method: DEFAULT_CONTEXT_SETTINGS.method,
  context_compact_threshold: DEFAULT_CONTEXT_SETTINGS.compactThreshold,
  context_sliding_threshold: DEFAULT_CONTEXT_SETTINGS.slidingThreshold,
  context_sliding_remove_percent: DEFAULT_CONTEXT_SETTINGS.slidingRemovePercent,
  context_subagents: DEFAULT_CONTEXT_SETTINGS.subagents,
  memory_enabled: true,
  memory_subagents: false,
  memory_agent_enabled: true,
  memory_agent_interval_minutes: 15,
  generative_ui: true,
  acp_agent: "default",
  search_provider: DEFAULT_SEARCH_PROVIDER,
  scrape_provider: DEFAULT_SCRAPE_PROVIDER,
};

/** Credentials are write-only: the browser learns whether a key is set, never its value. */
const SECRET_SETTING_KEYS = new Set<string>(Object.values(SEARCH_KEY_SETTINGS));

function publicSettings(raw: Record<string, unknown>): Record<string, unknown> {
  const out = { ...raw };
  for (const key of SECRET_SETTING_KEYS) delete out[key];
  return out;
}

const CONTEXT_PERCENT_KEYS = [
  "context_compact_threshold",
  "context_sliding_threshold",
  "context_sliding_remove_percent",
] as const;

function normalizeContextValue(key: string, value: unknown): unknown {
  if (key === "context_method") {
    if (!CONTEXT_METHODS.includes(value as ContextMethod)) {
      throw new Error(`Context method must be one of: ${CONTEXT_METHODS.join(", ")}.`);
    }
    return value;
  }
  if (key === "context_subagents") {
    if (typeof value !== "boolean") throw new Error("context_subagents must be true or false.");
    return value;
  }
  if ((CONTEXT_PERCENT_KEYS as readonly string[]).includes(key)) {
    const parsed = typeof value === "number" ? value : Number(value);
    const min = key === "context_sliding_remove_percent" ? 5 : 1;
    if (!Number.isFinite(parsed) || parsed < min || parsed > 100) {
      throw new Error(`${key} must be a number between ${min} and 100.`);
    }
    return Math.round(parsed);
  }
  return value;
}

function coerce(raw: Record<string, string>) {
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, value] of Object.entries(raw)) {
    if (value === "") {
      out[key] = null;
      continue;
    }
    try {
      out[key] = JSON.parse(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

/** null/"" clears the setting; anything else must be a number between 0 and 2. */
function normalizeTemperature(value: unknown): number | null {
  if (value === null || value === "") return null;
  if (typeof value !== "number" && typeof value !== "string") {
    throw new Error("Temperature must be a number between 0 and 2.");
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) {
    throw new Error("Temperature must be a number between 0 and 2.");
  }
  return Math.round(parsed * 100) / 100;
}

settingsRouter.get("/", async (_req, res, next) => {
  try {
    const settings = publicSettings(coerce(await repo.allSettings()));
    res.json({
      settings,
      context: await loadContextSettings(),
      generativeUi: await loadGenerativeUiSettings(),
      memoryAgent: await loadMemoryAgentSettings(),
      search: await searchConfigView(),
      datadir: datadir.path,
      defaultWorkspace: datadir.defaultWorkspace,
      platform: process.platform,
      providers: (await listProviderSummaries()).map((p) => ({
        id: p.id,
        name: p.name,
        baseUrl: p.baseUrl,
        docsUrl: p.docsUrl,
        modelCount: p.modelCount,
        hasKey: p.hasKey,
        isCustom: p.isCustom,
      })),
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.put("/", async (req, res, next) => {
  try {
    const body = { ...req.body };
    if ("temperature" in body) {
      try {
        body.temperature = normalizeTemperature(body.temperature);
      } catch (err) {
        return res.status(400).json({ error: (err as Error).message });
      }
    }
    for (const key of Object.keys(body)) {
      if (!key.startsWith("context_")) continue;
      try {
        body[key] = normalizeContextValue(key, body[key]);
      } catch (err) {
        return res.status(400).json({ error: (err as Error).message });
      }
    }
    for (const key of ["memory_enabled", "memory_subagents", "memory_agent_enabled", "generative_ui"]) {
      if (!(key in body)) continue;
      if (typeof body[key] !== "boolean") {
        return res.status(400).json({ error: `${key} must be true or false.` });
      }
    }
    if ("memory_agent_interval_minutes" in body) {
      const raw = body.memory_agent_interval_minutes;
      const parsed = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 1440) {
        return res
          .status(400)
          .json({ error: "The memory agent interval must be a whole number of minutes between 1 and 1440." });
      }
      body.memory_agent_interval_minutes = normalizeMemoryAgentInterval(parsed);
    }
    if ("search_provider" in body && !isSearchProvider(body.search_provider)) {
      return res.status(400).json({ error: `Search provider must be one of: ${SEARCH_PROVIDERS.join(", ")}.` });
    }
    if ("scrape_provider" in body && !isScrapeProvider(body.scrape_provider)) {
      return res.status(400).json({ error: `Scraper must be one of: ${SCRAPE_PROVIDERS.join(", ")}.` });
    }
    for (const key of SECRET_SETTING_KEYS) {
      if (!(key in body)) continue;
      if (body[key] !== null && body[key] !== undefined && typeof body[key] !== "string") {
        return res.status(400).json({ error: `${key} must be a string.` });
      }
    }
    if ("default_provider" in body || "default_model" in body) {
      const current = coerce(await repo.allSettings());
      const providerId = "default_provider" in body ? body.default_provider : current.default_provider;
      const modelId = "default_model" in body ? body.default_model : current.default_model;
      if (providerId && modelId) {
        const models = await getModels(String(providerId));
        const model = models.find((m) => m.id === String(modelId));
        if (!model) {
          return res.status(400).json({
            error: `Model “${modelId}” was not found for this provider. Fetch models or add it manually before selecting it.`,
          });
        }
        const missing = [
          model.contextWindow == null ? "context limit" : null,
          model.maxOutput == null ? "output limit" : null,
          model.vision == null ? "vision support" : null,
        ].filter(Boolean);
        if (missing.length) {
          return res.status(400).json({
            error: `Model “${modelId}” is missing required metadata (${missing.join(", ")}). Set the context limit, output limit, and vision support in Settings → Models before selecting it.`,
          });
        }
      }
    }
    for (const [key, value] of Object.entries(body)) {
      if (!/^[a-z0-9_]{1,64}$/i.test(key)) continue;
      await repo.setSetting(key, value === null || value === undefined ? "" : value);
    }
    if (["default_provider", "default_model", "default_workspace"].some((key) => key in body)) {
      // Editors reuse these settings through the shared ACP config file.
      await syncAcpConfig().catch(() => undefined);
    }
    if ("memory_agent_enabled" in body || "memory_agent_interval_minutes" in body) {
      // Re-arm or drop the per-chat timers with the new policy.
      await memoryAgentManager.refreshSettings().catch(() => undefined);
    }
    res.json({
      settings: publicSettings(coerce(await repo.allSettings())),
      context: await loadContextSettings(),
      generativeUi: await loadGenerativeUiSettings(),
      memoryAgent: await loadMemoryAgentSettings(),
      search: await searchConfigView(),
    });
  } catch (err) {
    next(err);
  }
});
