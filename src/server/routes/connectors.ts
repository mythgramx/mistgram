import { Router } from "express";
import { getConnectorViews, findConnector } from "../../composio/catalog.ts";
import { AuthCredentialsRequiredError, fetchToolkitAuthInfo } from "../../composio/client.ts";
import {
  checkConnectorStatus,
  disconnectConnector,
  startConnectorConnection,
} from "../../composio/connect.ts";
import {
  connectorsStorePath,
  readConnectorsStore,
  saveConnectorsStore,
  updateConnectorConfig,
} from "../../composio/store.ts";
import {
  loadConnectorTools,
  refreshConnectedToolkits,
  unregisterToolkitTools,
} from "../../composio/tools.ts";

export const connectorsRouter = Router();

function previewKey(apiKey: string): string | null {
  const value = apiKey.trim();
  if (!value) return null;
  if (value.length <= 8) return `${value.slice(0, 2)}…`;
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

function normalizeUserId(value: unknown): string {
  const userId = String(value ?? "").trim();
  if (!userId) return "";
  if (userId.length > 200) throw new Error("Composio user ID must be 200 characters or fewer.");
  if (!/^[A-Za-z0-9._@:-]+$/.test(userId)) {
    throw new Error("Composio user ID may only contain letters, numbers, dots, underscores, @, :, and hyphens.");
  }
  return userId;
}

async function statusPayload(force = false) {
  const store = await readConnectorsStore();
  const base = {
    configured: Boolean(store.apiKey),
    apiKeySet: Boolean(store.apiKey),
    apiKeyPreview: previewKey(store.apiKey),
    userId: store.userId,
    subAgentAccess: store.subAgentAccess,
    storeFile: connectorsStorePath(),
  };
  if (!store.apiKey) {
    return {
      ...base,
      connectors: [],
      total: 0,
      connectedCount: 0,
      fetchedAt: null,
      stale: false,
      error: null,
    };
  }
  try {
    const { connectors, fetchedAt, stale } = await getConnectorViews(store.apiKey, force);
    return {
      ...base,
      connectors,
      total: connectors.length,
      connectedCount: connectors.filter((connector) => connector.connected).length,
      fetchedAt,
      stale,
      error: null,
    };
  } catch (err) {
    return {
      ...base,
      connectors: [],
      total: 0,
      connectedCount: 0,
      fetchedAt: null,
      stale: false,
      error: (err as Error).message,
    };
  }
}

connectorsRouter.get("/", async (_req, res, next) => {
  try {
    res.json(await statusPayload());
  } catch (err) {
    next(err);
  }
});

connectorsRouter.put("/settings", async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const before = await readConnectorsStore();
    const patch: { apiKey?: string; userId?: string; subAgentAccess?: boolean } = {};
    if ("apiKey" in body) {
      if (body.apiKey !== null && typeof body.apiKey !== "string") {
        return res.status(400).json({ error: "Composio API key must be a string." });
      }
      const apiKey = String(body.apiKey ?? "").trim();
      if (apiKey.length > 500) {
        return res.status(400).json({ error: "Composio API key is too long." });
      }
      patch.apiKey = apiKey;
    }
    if ("userId" in body) {
      try {
        patch.userId = normalizeUserId(body.userId);
      } catch (err) {
        return res.status(400).json({ error: (err as Error).message });
      }
    }
    if ("subAgentAccess" in body) {
      if (typeof body.subAgentAccess !== "boolean") {
        return res.status(400).json({ error: "subAgentAccess must be true or false." });
      }
      patch.subAgentAccess = body.subAgentAccess;
    }
    await saveConnectorsStore(patch);
    const after = await readConnectorsStore();
    const identityChanged = before.apiKey !== after.apiKey || before.userId !== after.userId;
    await refreshConnectedToolkits().catch(() => {});
    res.json(await statusPayload(identityChanged));
  } catch (err) {
    next(err);
  }
});

connectorsRouter.post("/refresh", async (_req, res, next) => {
  try {
    const store = await readConnectorsStore();
    if (!store.apiKey) {
      return res.status(400).json({ error: "Add a Composio API key in Settings → Connectors first." });
    }
    res.json(await statusPayload(true));
  } catch (err) {
    next(err);
  }
});

connectorsRouter.patch("/:slug", async (req, res, next) => {
  try {
    const slug = String(req.params.slug ?? "").trim();
    if (!slug) return res.status(400).json({ error: "Connector name is required." });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const patch: { allowSubAgents?: boolean; enabled?: boolean } = {};
    if ("allowSubAgents" in body) {
      if (typeof body.allowSubAgents !== "boolean") {
        return res.status(400).json({ error: "allowSubAgents must be true or false." });
      }
      patch.allowSubAgents = body.allowSubAgents;
    }
    if ("enabled" in body) {
      if (typeof body.enabled !== "boolean") {
        return res.status(400).json({ error: "enabled must be true or false." });
      }
      patch.enabled = body.enabled;
    }
    const config = await updateConnectorConfig(slug, patch);
    if (config.enabled === false) {
      unregisterToolkitTools(slug);
    } else if (config.connectedAccountId && config.status === "ACTIVE") {
      await loadConnectorTools(slug).catch(() => {});
    }
    res.json({ slug, config });
  } catch (err) {
    next(err);
  }
});

function readCredentials(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const text = String(raw ?? "").trim();
    if (text) out[key] = text;
  }
  return out;
}

connectorsRouter.get("/:slug/auth", async (req, res, next) => {
  try {
    const store = await readConnectorsStore();
    if (!store.apiKey) {
      return res.status(400).json({ error: "Add a Composio API key in Settings → Connectors first." });
    }
    const slug = String(req.params.slug ?? "").trim();
    const toolkit = await findConnector(store.apiKey, slug);
    if (!toolkit) {
      return res.status(404).json({ error: `No OAuth-compatible connector matches “${slug}”.` });
    }
    const info = await fetchToolkitAuthInfo(store.apiKey, toolkit);
    res.json({
      connector: { slug: toolkit.slug, name: toolkit.name, logo: toolkit.logo, appUrl: toolkit.appUrl },
      managed: info.managed,
      authScheme: info.authScheme,
      fields: info.fields,
      hintUrl: info.hintUrl,
    });
  } catch (err) {
    next(err);
  }
});

connectorsRouter.post("/:slug/connect", async (req, res, next) => {
  try {
    const store = await readConnectorsStore();
    if (!store.apiKey) {
      return res.status(400).json({ error: "Add a Composio API key in Settings → Connectors first." });
    }
    const slug = String(req.params.slug ?? "").trim();
    const toolkit = await findConnector(store.apiKey, slug);
    if (!toolkit) {
      return res.status(404).json({ error: `No OAuth-compatible connector matches “${slug}”.` });
    }
    const credentials = readCredentials((req.body as Record<string, unknown> | undefined)?.credentials);
    const link = await startConnectorConnection(toolkit, credentials);
    res.json({
      connector: {
        slug: toolkit.slug,
        name: toolkit.name,
        logo: toolkit.logo,
        appUrl: toolkit.appUrl,
      },
      url: link.url,
      connectedAccountId: link.connectedAccountId,
    });
  } catch (err) {
    if (err instanceof AuthCredentialsRequiredError) {
      return res.status(409).json({
        error: err.message,
        requiresCredentials: true,
        connector: {
          slug: err.info.slug,
          name: String(err.info.slug),
          logo: null,
          appUrl: null,
        },
        authScheme: err.info.authScheme,
        fields: err.info.fields,
        hintUrl: err.info.hintUrl,
      });
    }
    next(err);
  }
});

connectorsRouter.get("/:slug/status", async (req, res, next) => {
  try {
    const slug = String(req.params.slug ?? "").trim();
    const status = await checkConnectorStatus(slug);
    res.json({ slug, ...status });
  } catch (err) {
    next(err);
  }
});

connectorsRouter.post("/:slug/disconnect", async (req, res, next) => {
  try {
    const slug = String(req.params.slug ?? "").trim();
    await disconnectConnector(slug);
    res.json({ slug, connected: false, status: null, connectedAccountId: null });
  } catch (err) {
    next(err);
  }
});
