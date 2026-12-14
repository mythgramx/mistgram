import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fetch as undiciFetch } from "undici";
import { datadir } from "../datadir/index.ts";
import { createLogger } from "../util/logger.ts";
import type { ModelInfo } from "./types.ts";

const log = createLogger("models.dev");
const CATALOG_URL = "https://models.dev/api.json";
const CACHE_FILE = join(datadir.cache, "models.dev.json");
const TTL = 12 * 60 * 60 * 1000;

interface CatalogModel {
  id: string;
  name?: string;
  reasoning?: boolean;
  tool_call?: boolean;
  attachment?: boolean;
  modalities?: { input?: string[]; output?: string[] };
  limit?: { context?: number; output?: number };
  cost?: { input?: number; output?: number };
}

interface CatalogProvider {
  id: string;
  name?: string;
  models: Record<string, CatalogModel>;
}

type Catalog = Record<string, CatalogProvider>;

let memory: { at: number; data: Catalog } | null = null;
let inflight: Promise<Catalog> | null = null;

async function readDisk(): Promise<{ at: number; data: Catalog } | null> {
  try {
    const raw = await readFile(CACHE_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed?.at && parsed?.data) return parsed;
  } catch {}
  return null;
}

/** models.dev is the metadata source for pricing, context windows and capabilities. */
export async function loadCatalog(): Promise<Catalog> {
  if (memory && Date.now() - memory.at < TTL) return memory.data;
  if (inflight) return inflight;
  inflight = (async () => {
    const disk = await readDisk();
    if (disk && Date.now() - disk.at < TTL) {
      memory = disk;
      return disk.data;
    }
    try {
      const res = await undiciFetch(CATALOG_URL, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as Catalog;
      memory = { at: Date.now(), data };
      writeFile(CACHE_FILE, JSON.stringify(memory)).catch(() => {});
      return data;
    } catch (err) {
      log.warn(`catalog fetch failed: ${(err as Error).message}`);
      if (disk) {
        memory = disk;
        return disk.data;
      }
      return {};
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

function normalizeKey(id: string): string {
  return id
    .toLowerCase()
    .replace(/^[a-z0-9_.-]+\//, "")
    .replace(/:(free|nitro|floor|online)$/, "")
    .replace(/[-_](latest|preview|beta|exp)$/, "")
    .replace(/[^a-z0-9.]+/g, "");
}

function findModel(provider: CatalogProvider, modelId: string): CatalogModel | undefined {
  const direct = provider.models[modelId];
  if (direct) return direct;
  const lower = modelId.toLowerCase();
  for (const [k, v] of Object.entries(provider.models)) if (k.toLowerCase() === lower) return v;
  const want = normalizeKey(modelId);
  let fuzzy: CatalogModel | undefined;
  for (const [k, v] of Object.entries(provider.models)) {
    const nk = normalizeKey(k);
    if (nk === want) return v;
    if (!fuzzy && (nk.endsWith(want) || want.endsWith(nk))) fuzzy = v;
  }
  return fuzzy;
}

/** Fill missing model metadata (price, context, vision, tools, reasoning) from the catalog. */
export async function enrichModels(metaKey: string | null | undefined, models: ModelInfo[]): Promise<ModelInfo[]> {
  if (!metaKey) return models;
  const catalog = await loadCatalog();
  const provider = catalog[metaKey];
  if (!provider?.models) return models;
  return models.map((m) => {
    const c = findModel(provider, m.id);
    if (!c) return m;
    const inputs = c.modalities?.input ?? [];
    return {
      ...m,
      name: m.name && m.name !== m.id ? m.name : (c.name ?? m.id),
      contextWindow: m.contextWindow ?? c.limit?.context ?? null,
      maxOutput: m.maxOutput ?? c.limit?.output ?? null,
      inputPrice: c.cost?.input ?? m.inputPrice ?? null,
      outputPrice: c.cost?.output ?? m.outputPrice ?? null,
      vision: m.vision ?? (inputs.length ? inputs.includes("image") : (c.attachment ?? null)),
      tools: m.tools ?? c.tool_call ?? null,
      reasoning: m.reasoning ?? c.reasoning ?? null,
      source: m.source === "auto" ? "catalog" : m.source,
    };
  });
}
