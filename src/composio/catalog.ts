import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { datadir } from "../datadir/index.ts";
import { fetchConnectedAccounts, fetchOAuthToolkits, isOAuthScheme, pickOAuthScheme } from "./client.ts";
import { readConnectorsStore } from "./store.ts";
import type { ComposioConnectedAccount, ComposioToolkit, ConnectorView } from "./types.ts";

const CACHE_VERSION = 2;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

interface CatalogCache {
  version: number;
  fetchedAt: number;
  toolkits: ComposioToolkit[];
}

export interface ConnectorCatalog {
  toolkits: ComposioToolkit[];
  fetchedAt: number;
  stale: boolean;
}

let memory: CatalogCache | null = null;
let inflight: Promise<CatalogCache> | null = null;

async function readCacheFile(): Promise<CatalogCache | null> {
  try {
    const raw = JSON.parse(await readFile(datadir.composioCacheFile, "utf8")) as CatalogCache;
    if (!Array.isArray(raw?.toolkits) || raw.version !== CACHE_VERSION) return null;
    return { version: CACHE_VERSION, fetchedAt: Number(raw.fetchedAt ?? 0), toolkits: raw.toolkits };
  } catch {
    return null;
  }
}

async function writeCacheFile(cache: CatalogCache): Promise<void> {
  await mkdir(dirname(datadir.composioCacheFile), { recursive: true });
  await writeFile(datadir.composioCacheFile, `${JSON.stringify(cache, null, 2)}\n`, "utf8");
}

/**
 * Return every OAuth-compatible toolkit Composio exposes. The result is cached on disk so the
 * 450+ item catalog is not re-fetched on every page load, but a forced refresh always hits the API.
 */
export async function loadCatalog(apiKey: string, force = false): Promise<ConnectorCatalog> {
  const now = Date.now();
  if (!force && memory && now - memory.fetchedAt < CACHE_TTL_MS) {
    return { toolkits: memory.toolkits, fetchedAt: memory.fetchedAt, stale: false };
  }
  if (!force && !memory) {
    const file = await readCacheFile();
    if (file && now - file.fetchedAt < CACHE_TTL_MS) {
      memory = file;
      return { toolkits: file.toolkits, fetchedAt: file.fetchedAt, stale: false };
    }
  }

  if (!inflight) {
    inflight = (async () => {
      const toolkits = await fetchOAuthToolkits(apiKey);
      const cache: CatalogCache = { version: CACHE_VERSION, fetchedAt: Date.now(), toolkits };
      memory = cache;
      await writeCacheFile(cache);
      return cache;
    })();
  }

  try {
    const cache = await inflight;
    return { toolkits: cache.toolkits, fetchedAt: cache.fetchedAt, stale: false };
  } catch (err) {
    const fallback = memory ?? (await readCacheFile());
    if (fallback?.toolkits?.length) {
      memory = fallback;
      return { toolkits: fallback.toolkits, fetchedAt: fallback.fetchedAt, stale: true };
    }
    throw err;
  } finally {
    inflight = null;
  }
}

function pickAccount(
  accounts: ComposioConnectedAccount[],
): Map<string, ComposioConnectedAccount> {
  const byToolkit = new Map<string, ComposioConnectedAccount>();
  for (const account of accounts) {
    const existing = byToolkit.get(account.toolkitSlug);
    if (!existing || (account.status === "ACTIVE" && existing.status !== "ACTIVE")) {
      byToolkit.set(account.toolkitSlug, account);
    }
  }
  return byToolkit;
}

export async function getConnectorViews(
  apiKey: string,
  force = false,
): Promise<{ connectors: ConnectorView[]; fetchedAt: number; stale: boolean }> {
  const [store, catalog] = await Promise.all([readConnectorsStore(), loadCatalog(apiKey, force)]);
  let accounts: ComposioConnectedAccount[] = [];
  try {
    accounts = await fetchConnectedAccounts(apiKey, store.userId);
  } catch {
    // The stored status still lets the UI show the last known connection when the API is down.
  }
  const byToolkit = pickAccount(
    accounts.filter((account) => !account.userId || account.userId === store.userId),
  );

  const connectors = catalog.toolkits.map((toolkit): ConnectorView => {
    const config = store.connectors[toolkit.slug];
    const account = byToolkit.get(toolkit.slug);
    const connectedAccountId = account?.id ?? config?.connectedAccountId ?? null;
    const status = account?.status ?? config?.status ?? null;
    return {
      ...toolkit,
      managedAuth: toolkit.managedAuthSchemes.some(isOAuthScheme),
      authScheme: pickOAuthScheme(toolkit.managedAuthSchemes) ?? pickOAuthScheme(toolkit.authSchemes),
      connected: status === "ACTIVE",
      connectedAccountId,
      status,
      allowSubAgents: config?.allowSubAgents ?? false,
      enabled: config?.enabled !== false,
    };
  });

  connectors.sort((a, b) => {
    if (a.connected !== b.connected) return a.connected ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return { connectors, fetchedAt: catalog.fetchedAt, stale: catalog.stale };
}

/** Resolve a connector by exact slug first, then by display name (case-insensitive). */
export async function findConnector(apiKey: string, name: string): Promise<ComposioToolkit | null> {
  const catalog = await loadCatalog(apiKey);
  const needle = name.trim().toLowerCase();
  if (!needle) return null;
  return (
    catalog.toolkits.find((toolkit) => toolkit.slug.toLowerCase() === needle) ??
    catalog.toolkits.find((toolkit) => toolkit.name.toLowerCase() === needle) ??
    null
  );
}

/** Toolkit slugs a sub-agent may use: connected, enabled, and explicitly shared. */
export async function subAgentToolkitSlugs(): Promise<string[]> {
  const store = await readConnectorsStore();
  if (!store.subAgentAccess) return [];
  return Object.entries(store.connectors)
    .filter(
      ([, config]) =>
        config.connectedAccountId && config.status === "ACTIVE" && config.enabled && config.allowSubAgents,
    )
    .map(([slug]) => slug);
}

/** Test hook: clear the in-process catalog cache. */
export function resetCatalogCache(): void {
  memory = null;
  inflight = null;
}
