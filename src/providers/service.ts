import { repo, type ModelRow, type ProviderRow } from "../db/repo.ts";
import { BUILTIN_PROVIDERS, getProviderDef } from "./registry.ts";
import { enrichModels } from "./metadata.ts";
import { listModels, normalizeBaseUrl } from "./client.ts";
import type { ModelInfo, ProviderConfig } from "./types.ts";
import { newId } from "../util/ids.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("providers");

export function rowToModelInfo(row: ModelRow): ModelInfo {
  return {
    id: row.model_id,
    name: row.display_name ?? row.model_id,
    contextWindow: row.context_window,
    maxOutput: row.max_output,
    inputPrice: row.input_price,
    outputPrice: row.output_price,
    vision: row.vision === null ? null : row.vision === 1,
    reasoning: row.reasoning === null ? null : row.reasoning === 1,
    tools: row.tools === null ? null : row.tools === 1,
    source: (row.source as ModelInfo["source"]) ?? "auto",
  };
}

export async function resolveProvider(id: string): Promise<ProviderConfig> {
  const def = getProviderDef(id);
  const row = await repo.getProvider(id);
  if (!def && !row) throw new Error(`Unknown provider: ${id}`);
  const storedHeaders = parseHeaders(row?.headers ?? null) ?? {};
  const headers: Record<string, string> = { ...def?.headers, ...storedHeaders };
  return {
    id,
    name: row?.name ?? def?.name ?? id,
    baseUrl: normalizeBaseUrl(row?.base_url || def?.baseUrl || ""),
    apiKey: row?.api_key ?? null,
    kind: (row?.kind as ProviderConfig["kind"]) ?? def?.kind ?? "openai",
    modelsUrl: row?.models_url ?? null,
    headers,
    isCustom: row ? row.is_custom === 1 : false,
    enabled: row ? row.enabled === 1 : true,
    reasoningEnabled: row ? row.reasoning_enabled === 1 : false,
    reasoningEffort: row?.reasoning_effort ?? null,
  };
}

export interface ProviderSummary {
  id: string;
  name: string;
  baseUrl: string;
  kind: string;
  requiresKey: boolean;
  isCustom: boolean;
  enabled: boolean;
  hasKey: boolean;
  docsUrl?: string;
  description?: string;
  local?: boolean;
  headers: Record<string, string> | null;
  reasoningEnabled: boolean;
  reasoningEffort: string | null;
  modelCount: number;
  modelsFetchedAt: number | null;
}

function parseHeaders(raw: string | null): Record<string, string> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, string>) : null;
  } catch {
    return null;
  }
}

export async function listProviderSummaries(): Promise<ProviderSummary[]> {
  const rows = await repo.listProviders();
  const rowMap = new Map(rows.map((r) => [r.id, r]));
  const out: ProviderSummary[] = [];

  for (const def of BUILTIN_PROVIDERS) {
    const row = rowMap.get(def.id);
    const models = await repo.listModels(def.id);
    out.push({
      id: def.id,
      name: row?.name ?? def.name,
      baseUrl: row?.base_url ?? def.baseUrl,
      kind: row?.kind ?? def.kind ?? "openai",
      requiresKey: def.requiresKey,
      isCustom: false,
      enabled: row ? row.enabled === 1 : true,
      hasKey: Boolean(row?.api_key),
      docsUrl: def.docsUrl,
      description: def.description,
      local: def.local,
      headers: parseHeaders(row?.headers ?? null),
      reasoningEnabled: row ? row.reasoning_enabled === 1 : false,
      reasoningEffort: row?.reasoning_effort ?? null,
      modelCount: models.length,
      modelsFetchedAt: models.length ? Math.max(...models.map((m) => m.updated_at)) : null,
    });
    rowMap.delete(def.id);
  }

  for (const row of rowMap.values()) {
    const models = await repo.listModels(row.id);
    out.push({
      id: row.id,
      name: row.name,
      baseUrl: row.base_url,
      kind: row.kind,
      requiresKey: false,
      isCustom: row.is_custom === 1,
      enabled: row.enabled === 1,
      hasKey: Boolean(row.api_key),
      headers: parseHeaders(row.headers),
      reasoningEnabled: row.reasoning_enabled === 1,
      reasoningEffort: row.reasoning_effort ?? null,
      modelCount: models.length,
      modelsFetchedAt: models.length ? Math.max(...models.map((m) => m.updated_at)) : null,
    });
  }
  return out;
}

export async function getModels(providerId: string): Promise<ModelInfo[]> {
  const rows = await repo.listModels(providerId);
  return rows.map(rowToModelInfo);
}

export async function refreshModels(providerId: string): Promise<ModelInfo[]> {
  const cfg = await resolveProvider(providerId);
  const def = getProviderDef(providerId);
  let models: ModelInfo[] = [];
  try {
    models = await listModels(cfg, def);
  } catch (err) {
    const fallback = def?.fallbackModels ?? [];
    if (fallback.length) {
      log.warn(`${providerId}: model discovery failed (${(err as Error).message}); using built-in list`);
      models = fallback.map((m) => ({ ...m, source: "fallback" as const }));
    } else {
      throw new Error(`Could not fetch models from ${cfg.name}: ${(err as Error).message}`);
    }
  }
  if (!models.length && def?.fallbackModels?.length) models = def.fallbackModels.map((m) => ({ ...m, source: "fallback" as const }));
  const enriched = await enrichModels(def?.metaKey ?? null, models);
  await repo.replaceModels(providerId, enriched);
  return getModels(providerId);
}

export async function saveProviderConfig(input: {
  id?: string;
  name: string;
  baseUrl: string;
  apiKey?: string | null;
  modelsUrl?: string | null;
  kind?: string;
  isCustom: boolean;
  enabled?: boolean;
  headers?: Record<string, string> | null;
  reasoningEnabled?: boolean;
  reasoningEffort?: string | null;
}) {
  const id = input.id?.trim() || `custom_${input.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 24)}_${newId("p").split("_")[1]}`;
  const existing = await repo.getProvider(id);
  const def = getProviderDef(id);
  await repo.upsertProvider({
    id,
    name: input.name.trim() || def?.name || id,
    baseUrl: normalizeBaseUrl(input.baseUrl || def?.baseUrl || ""),
    apiKey: input.apiKey?.trim() ? input.apiKey.trim() : (input.apiKey === null ? null : existing?.api_key ?? null),
    kind: input.kind ?? def?.kind ?? "openai",
    modelsUrl: input.modelsUrl?.trim() || null,
    isCustom: input.isCustom,
    enabled: input.enabled,
    headers: input.headers,
    reasoningEnabled: input.reasoningEnabled,
    reasoningEffort:
      input.reasoningEffort === undefined
        ? undefined
        : input.reasoningEffort?.trim() === "default"
          ? null
          : input.reasoningEffort,
  });
  return id;
}

export async function addManualModel(
  providerId: string,
  model: { id: string; name?: string | null; contextWindow: number; maxOutput: number; vision: boolean },
): Promise<ModelInfo[]> {
  await repo.addManualModel(providerId, model);
  return getModels(providerId);
}

export async function removeManualModel(providerId: string, modelId: string): Promise<ModelInfo[]> {
  await repo.deleteManualModel(providerId, modelId);
  return getModels(providerId);
}

export async function getProviderRow(id: string): Promise<ProviderRow | undefined> {
  return repo.getProvider(id);
}
