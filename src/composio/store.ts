import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { datadir } from "../datadir/index.ts";
import { db } from "../db/index.ts";
import { repo, type ConnectorRow } from "../db/repo.ts";
import { Mutex } from "../util/async.ts";
import { createLogger } from "../util/logger.ts";
import { readJson } from "../util/store.ts";
import type { ConnectorConfig, ConnectorsStore } from "./types.ts";

const VERSION = 1;
const DEFAULT_USER_ID = "mistgram";
const LEGACY_CONNECTORS_DIR = join(datadir.path, "connectors");
const LEGACY_CONNECTORS_FILE = join(LEGACY_CONNECTORS_DIR, "connectors.json");
const log = createLogger("composio");
const lock = new Mutex();
let cached: ConnectorsStore | null = null;
let legacyMigration: Promise<void> | null = null;

export function connectorsStorePath(): string {
  return datadir.databaseFile;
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

function configFromRow(row: ConnectorRow): ConnectorConfig {
  return {
    allowSubAgents: row.allow_sub_agents === 1,
    enabled: row.enabled === 1,
    connectedAccountId: row.connected_account_id,
    status: row.status,
    connectedAt: row.connected_at,
    alias: row.alias,
  };
}

async function readFromDb(): Promise<ConnectorsStore> {
  const [settings, rows] = await Promise.all([repo.getConnectorSettings(), repo.listConnectors()]);
  const connectors: Record<string, ConnectorConfig> = {};
  for (const row of rows) connectors[row.slug] = configFromRow(row);
  return {
    version: VERSION,
    apiKey: settings?.api_key?.trim() ?? "",
    userId: settings?.user_id?.trim() || DEFAULT_USER_ID,
    subAgentAccess: settings?.sub_agent_access === 1,
    connectors,
    updatedAt: settings?.updated_at ?? 0,
  };
}

async function removeLegacyDir(): Promise<void> {
  await rm(LEGACY_CONNECTORS_DIR, { recursive: true, force: true }).catch((err: Error) => {
    log.warn(`could not remove legacy connectors directory: ${err.message}`);
  });
}

async function migrateLegacyJson(): Promise<void> {
  if (legacyMigration) return legacyMigration;
  legacyMigration = (async () => {
    if (!existsSync(LEGACY_CONNECTORS_FILE)) {
      if (existsSync(LEGACY_CONNECTORS_DIR)) await removeLegacyDir();
      return;
    }
    const raw = await readJson<unknown>(LEGACY_CONNECTORS_FILE);
    if (raw === null) {
      log.warn(`legacy connectors file is not valid JSON: ${LEGACY_CONNECTORS_FILE}`);
      return;
    }
    const legacy = normalize(raw);
    const current = await readFromDb();
    if (!current.apiKey && Object.keys(current.connectors).length === 0) {
      const statements: { sql: string; params?: unknown[] }[] = [
        {
          sql: `INSERT INTO connector_settings(id, api_key, user_id, sub_agent_access, updated_at)
                VALUES (1,?,?,?,?)
                ON CONFLICT(id) DO UPDATE SET
                  api_key = excluded.api_key,
                  user_id = excluded.user_id,
                  sub_agent_access = excluded.sub_agent_access,
                  updated_at = excluded.updated_at`,
          params: [legacy.apiKey, legacy.userId, legacy.subAgentAccess ? 1 : 0, legacy.updatedAt || Date.now()],
        },
        ...Object.entries(legacy.connectors).map(([slug, config]) => ({
          sql: `INSERT INTO connectors(slug, allow_sub_agents, enabled, connected_account_id, status, connected_at, alias)
                VALUES (?,?,?,?,?,?,?)
                ON CONFLICT(slug) DO UPDATE SET
                  allow_sub_agents = excluded.allow_sub_agents,
                  enabled = excluded.enabled,
                  connected_account_id = excluded.connected_account_id,
                  status = excluded.status,
                  connected_at = excluded.connected_at,
                  alias = excluded.alias`,
          params: [
            slug,
            config.allowSubAgents ? 1 : 0,
            config.enabled ? 1 : 0,
            config.connectedAccountId,
            config.status,
            config.connectedAt,
            config.alias,
          ],
        })),
      ];
      await db.execMany(statements);
      log.info(`migrated ${Object.keys(legacy.connectors).length} connectors from JSON to SQLite`);
    } else {
      log.info("ignored legacy connectors JSON because SQLite already has connector data");
    }
    cached = null;
    await removeLegacyDir();
  })().catch((err: Error) => {
    log.warn(`connector migration failed: ${err.message}`);
    legacyMigration = null;
  });
  return legacyMigration;
}

export async function readConnectorsStore(): Promise<ConnectorsStore> {
  if (cached) return cached;
  await migrateLegacyJson();
  cached = await readFromDb();
  return cached;
}

export async function ensureConnectorsStore(): Promise<ConnectorsStore> {
  await migrateLegacyJson();
  if (!(await repo.getConnectorSettings())) {
    await repo.upsertConnectorSettings({
      apiKey: "",
      userId: DEFAULT_USER_ID,
      subAgentAccess: false,
      updatedAt: Date.now(),
    });
  }
  cached = await readFromDb();
  return cached;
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
    const statements: { sql: string; params?: unknown[] }[] = [
      {
        sql: `INSERT INTO connector_settings(id, api_key, user_id, sub_agent_access, updated_at)
              VALUES (1,?,?,?,?)
              ON CONFLICT(id) DO UPDATE SET
                api_key = excluded.api_key,
                user_id = excluded.user_id,
                sub_agent_access = excluded.sub_agent_access,
                updated_at = excluded.updated_at`,
        params: [next.apiKey, next.userId, next.subAgentAccess ? 1 : 0, next.updatedAt],
      },
    ];
    if (identityChanged) statements.push({ sql: "DELETE FROM connectors" });
    await db.execMany(statements);
    cached = next;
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
    await repo.upsertConnector(slug, nextConfig);
    cached = {
      ...current,
      connectors: { ...current.connectors, [slug]: nextConfig },
      updatedAt: Date.now(),
    };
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
  legacyMigration = null;
}
