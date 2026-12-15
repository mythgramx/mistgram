import { sleep } from "../util/async.ts";
import {
  createConnectLink,
  deleteConnectedAccount,
  ensureAuthConfig,
  fetchConnectedAccounts,
  getConnectedAccount,
} from "./client.ts";
import { readConnectorsStore, updateConnectorConfig } from "./store.ts";
import { loadConnectorTools, unregisterToolkitTools } from "./tools.ts";
import type { ComposioToolkit } from "./types.ts";

export interface StartConnectionResult {
  url: string;
  connectedAccountId: string | null;
}

export interface ConnectionStatus {
  connected: boolean;
  status: string | null;
  connectedAccountId: string | null;
}

function requireKey(apiKey: string): string {
  if (!apiKey.trim()) {
    throw new Error(
      "Composio is not configured. Add your Composio API key in Settings → Connectors, then try again.",
    );
  }
  return apiKey;
}

/** Create the Composio Connect Link the user opens to authorize a connector. */
export async function startConnectorConnection(
  toolkit: ComposioToolkit,
  credentials: Record<string, string> = {},
): Promise<StartConnectionResult> {
  const store = await readConnectorsStore();
  const apiKey = requireKey(store.apiKey);
  const authConfigId = await ensureAuthConfig(apiKey, toolkit, credentials);
  const link = await createConnectLink(apiKey, authConfigId, store.userId);
  await updateConnectorConfig(toolkit.slug, {
    connectedAccountId: link.connectedAccountId,
    status: "INITIATED",
    alias: toolkit.name,
  });
  return { url: link.url, connectedAccountId: link.connectedAccountId };
}

/**
 * Reconcile one connector with Composio and persist the result. Tools are registered as soon as
 * the account becomes ACTIVE so the agent can use the connector immediately.
 */
export async function checkConnectorStatus(
  toolkitSlug: string,
  connectedAccountId?: string | null,
): Promise<ConnectionStatus> {
  const store = await readConnectorsStore();
  const apiKey = requireKey(store.apiKey);
  const config = store.connectors[toolkitSlug];
  const knownId = connectedAccountId ?? config?.connectedAccountId ?? null;

  let accountId = knownId;
  let status: string | null = config?.status ?? null;

  if (knownId) {
    const account = await getConnectedAccount(apiKey, knownId);
    if (account) {
      accountId = account.id;
      status = account.status;
    } else {
      accountId = null;
      status = "MISSING";
    }
  } else {
    const accounts = (await fetchConnectedAccounts(apiKey, store.userId)).filter(
      (account) => !account.userId || account.userId === store.userId,
    );
    const account =
      accounts.find((item) => item.toolkitSlug === toolkitSlug && item.status === "ACTIVE") ??
      accounts.find((item) => item.toolkitSlug === toolkitSlug);
    if (account) {
      accountId = account.id;
      status = account.status;
    }
  }

  const connected = status === "ACTIVE";
  if (accountId !== config?.connectedAccountId || status !== config?.status) {
    await updateConnectorConfig(toolkitSlug, {
      connectedAccountId: accountId,
      status,
      connectedAt: connected ? (config?.connectedAt ?? Date.now()) : null,
    });
  }

  if (connected) {
    try {
      await loadConnectorTools(toolkitSlug);
    } catch {
      // Status stays connected even when the tool catalog cannot be fetched right now.
    }
  } else {
    unregisterToolkitTools(toolkitSlug);
  }

  return { connected, status, connectedAccountId: accountId };
}

export async function disconnectConnector(toolkitSlug: string): Promise<void> {
  const store = await readConnectorsStore();
  const id = store.connectors[toolkitSlug]?.connectedAccountId;
  if (store.apiKey && id) await deleteConnectedAccount(store.apiKey, id);
  await updateConnectorConfig(toolkitSlug, {
    connectedAccountId: null,
    status: null,
    connectedAt: null,
  });
  unregisterToolkitTools(toolkitSlug);
}

/** Poll until the account is ACTIVE, the caller aborts, or the three-minute window closes. */
export async function waitForConnection(
  toolkitSlug: string,
  connectedAccountId: string | null,
  options: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {},
): Promise<ConnectionStatus> {
  const timeoutMs = options.timeoutMs ?? 3 * 60 * 1000;
  const intervalMs = options.intervalMs ?? 3000;
  const deadline = Date.now() + timeoutMs;
  let last: ConnectionStatus = {
    connected: false,
    status: "INITIATED",
    connectedAccountId,
  };

  while (Date.now() < deadline) {
    if (options.signal?.aborted) return last;
    try {
      last = await checkConnectorStatus(toolkitSlug, connectedAccountId);
      if (last.connected) return last;
    } catch {
      // Transient API errors keep the polling loop alive until the deadline.
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(intervalMs, remaining));
  }
  return last;
}
