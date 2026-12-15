import { mkdir, rename, writeFile } from "node:fs/promises";
import { datadir } from "../datadir/index.ts";
import { Mutex } from "../util/async.ts";
import { pathExists, readJson } from "../util/store.ts";
import type { ConnectorConfig, ConnectorsStore } from "./types.ts";

const VERSION = 1;
const DEFAULT_USER_ID = "mistgram";
const lock = new Mutex();
let cached: ConnectorsStore | null = null;

export function connectorsFilePath(): string {
  return datadir.connectorsFile;
}

export function defaultUserId(): string {
  return DEFAULT_USER_ID;
}

function defaultConnectorConfig(): ConnectorConfig {
  return {
    allowSubAgents: false,
    enabled: true,
    connectedAccountId: null,
    status: null,
    connectedAt: null,
    alias: null,
  };
}

function normalize(raw: unknown): ConnectorsStore {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const connectors: Record<string, ConnectorConfig> = {};
  const source = value.connectors && typeof value.connectors === "object" ? value.connectors : {};
  for (const [slug, entry] of Object.entries(source as Record<string, unknown>)) {
    if (!slug) continue;
    const config = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    connectors[slug] = {
      allowSubAgents: Boolean(config.allowSubAgents),
      enabled: config.enabled !== false,
      connectedAccountId: config.connectedAccountId ? String(config.connectedAccountId) : null,
      status: config.status ? String(config.status) : null,
      connectedAt: typeof config.connectedAt === "number" ? config.connectedAt : null,
      alias: config.alias ? String(config.alias) : null,
    };
  }
  return {
    version: VERSION,
    apiKey: typeof value.apiKey === "string" ? value.apiKey.trim() : "",
    userId:
      typeof value.userId === "string" && value.userId.trim() ? value.userId.trim() : DEFAULT_USER_ID,
    subAgentAccess: Boolean(value.subAgentAccess),
    connectors,
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : 0,
  };
}

async function persist(store: ConnectorsStore): Promise<void> {
  await mkdir(datadir.connectors, { recursive: true });
  const file = connectorsFilePath();
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, `${JSON.stringify(store, null, 2)}\n`, "utf8");
  await rename(temp, file);
}

export async function readConnectorsStore(): Promise<ConnectorsStore> {
  if (cached) return cached;
  cached = normalize(await readJson<unknown>(connectorsFilePath()));
  return cached;
}

export async function ensureConnectorsStore(): Promise<ConnectorsStore> {
  const store = await readConnectorsStore();
  if (!(await pathExists(connectorsFilePath()))) await persist(store);
  return store;
}

export async function saveConnectorsStore(
  patch: Partial<Pick<ConnectorsStore, "apiKey" | "userId" | "subAgentAccess">>,
): Promise<ConnectorsStore> {
  return lock.run(async () => {
    const current = await readConnectorsStore();
    const nextApiKey = patch.apiKey !== undefined ? String(patch.apiKey).trim() : current.apiKey;
    const nextUserId =
      patch.userId !== undefined ? String(patch.userId).trim() || DEFAULT_USER_ID : current.userId;
    // Connected accounts belong to one Composio key/user pair; switching either invalidates them.
    const identityChanged = nextApiKey !== current.apiKey || nextUserId !== current.userId;
    const next: ConnectorsStore = {
      ...current,
      apiKey: nextApiKey,
      userId: nextUserId,
      ...(patch.subAgentAccess !== undefined ? { subAgentAccess: Boolean(patch.subAgentAccess) } : {}),
      connectors: identityChanged ? {} : current.connectors,
      updatedAt: Date.now(),
    };
    cached = next;
    await persist(next);
    return next;
  });
}

export async function updateConnectorConfig(
  slug: string,
  patch: Partial<ConnectorConfig>,
): Promise<ConnectorConfig> {
  return lock.run(async () => {
    const current = await readConnectorsStore();
    const nextConfig: ConnectorConfig = {
      ...defaultConnectorConfig(),
      ...current.connectors[slug],
      ...patch,
    };
    const next: ConnectorsStore = {
      ...current,
      connectors: { ...current.connectors, [slug]: nextConfig },
      updatedAt: Date.now(),
    };
    cached = next;
    await persist(next);
    return nextConfig;
  });
}

export async function getConnectorConfig(slug: string): Promise<ConnectorConfig> {
  const store = await readConnectorsStore();
  return { ...defaultConnectorConfig(), ...store.connectors[slug] };
}

/** Test hook: drop the in-process cache so a new MISTGRAM_ROOT is picked up. */
export function resetConnectorsStoreCache(): void {
  cached = null;
}
