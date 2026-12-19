import { Router, type Request, type Response } from "express";
import busboy from "busboy";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { channelManager } from "../../channels/manager.ts";
import { catalogEntry, catalogList, missingChannelFields } from "../../channels/catalog.ts";
import {
  countConversations,
  createChannel,
  deleteChannel,
  getChannel,
  listChannels,
  listConversations,
  listOutbox,
  updateChannel,
} from "../../channels/store.ts";
import { CHANNEL_KINDS, type ChannelKind, type ChannelRecord, type InboundFile } from "../../channels/types.ts";
import { webchatWidgetHtml } from "../../channels/widget.ts";
import { datadir } from "../../datadir/index.ts";
import { createLogger } from "../../util/logger.ts";

const log = createLogger("channels-api");
const MASK = "••••••••";
const MAX_BODY = 1 * 1024 * 1024;

// ---- public routes (mounted before express.json) ----------------------

function queryValue(value: unknown): string {
  if (Array.isArray(value)) return String(value[0] ?? "");
  return value === undefined ? "" : String(value);
}

function readRaw(req: Request, limit = MAX_BODY): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > limit) {
        reject(new Error("Request body is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolvePromise(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function publicChannel(id: string, kind: ChannelKind): Promise<ChannelRecord | null> {
  const channel = await getChannel(id);
  return channel && channel.kind === kind && channel.enabled ? channel : null;
}

export const channelWebhooksRouter = Router();

channelWebhooksRouter.get("/webhooks/whatsapp/:id", async (req, res) => {
  try {
    const result = await channelManager.handleWebhook("whatsapp", req.params.id, {
      method: "GET",
      query: Object.fromEntries(Object.entries(req.query).map(([key, value]) => [key, queryValue(value)])),
      headers: req.headers as Record<string, string | string[] | undefined>,
      rawBody: "",
    });
    res.status(result.status).type(result.contentType ?? "text/plain").send(result.body);
  } catch (err) {
    res.status(500).type("text/plain").send((err as Error).message);
  }
});

channelWebhooksRouter.post("/webhooks/whatsapp/:id", async (req, res) => {
  try {
    const rawBody = await readRaw(req, 2 * 1024 * 1024);
    const result = await channelManager.handleWebhook("whatsapp", req.params.id, {
      method: "POST",
      query: Object.fromEntries(Object.entries(req.query).map(([key, value]) => [key, queryValue(value)])),
      headers: req.headers as Record<string, string | string[] | undefined>,
      rawBody,
    });
    res.status(result.status).type(result.contentType ?? "text/plain").send(result.body);
  } catch (err) {
    res.status(500).type("text/plain").send((err as Error).message);
  }
});

channelWebhooksRouter.get("/webhooks/wechat/:id", async (req, res) => {
  try {
    const result = await channelManager.handleWebhook("wechat", req.params.id, {
      method: "GET",
      query: Object.fromEntries(Object.entries(req.query).map(([key, value]) => [key, queryValue(value)])),
      headers: req.headers as Record<string, string | string[] | undefined>,
      rawBody: "",
    });
    res.status(result.status).type(result.contentType ?? "text/plain").send(result.body);
  } catch (err) {
    res.status(500).type("text/plain").send((err as Error).message);
  }
});

channelWebhooksRouter.post("/webhooks/wechat/:id", async (req, res) => {
  try {
    const rawBody = await readRaw(req, 2 * 1024 * 1024);
    const result = await channelManager.handleWebhook("wechat", req.params.id, {
      method: "POST",
      query: Object.fromEntries(Object.entries(req.query).map(([key, value]) => [key, queryValue(value)])),
      headers: req.headers as Record<string, string | string[] | undefined>,
      rawBody,
    });
    res.status(result.status).type(result.contentType ?? "text/plain").send(result.body);
  } catch (err) {
    res.status(500).type("text/plain").send((err as Error).message);
  }
});

// ---- webchat widget (public capability URL) ---------------------------

channelWebhooksRouter.get("/webchat/:id/widget", async (req, res) => {
  const channel = await publicChannel(req.params.id, "webchat").catch(() => null);
  if (!channel) return res.status(404).type("text/plain").send("Webchat channel not found.");
  res.set({ "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.type("html").send(webchatWidgetHtml(channel));
});

channelWebhooksRouter.get("/webchat/:id/messages", async (req, res) => {
  const channel = await publicChannel(req.params.id, "webchat").catch(() => null);
  if (!channel) return res.status(404).json({ error: "Webchat channel not found." });
  const conversationId = queryValue(req.query.conversationId);
  if (!conversationId) return res.status(400).json({ error: "conversationId is required." });
  const after = Number(queryValue(req.query.after) || 0) || 0;
  const messages = await listOutbox(channel.id, conversationId, after, 100);
  res.set("cache-control", "no-store");
  res.json({ messages });
});

channelWebhooksRouter.post("/webchat/:id/messages", async (req, res) => {
  const channel = await publicChannel(req.params.id, "webchat").catch(() => null);
  if (!channel) return res.status(404).json({ error: "Webchat channel not found." });

  const contentType = String(req.headers["content-type"] ?? "");
  try {
    if (contentType.includes("multipart/form-data")) {
      const parsed = await parseMultipart(req);
      await deliverWebchat(channel, parsed.conversationId, parsed.text, parsed.files);
      return res.json({ ok: true });
    }
    const raw = await readRaw(req);
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    await deliverWebchat(
      channel,
      String(body.conversationId ?? ""),
      String(body.text ?? ""),
      [],
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

channelWebhooksRouter.get("/webchat/:id/files/:fileId", async (req, res) => {
  const channel = await publicChannel(req.params.id, "webchat").catch(() => null);
  if (!channel) return res.status(404).type("text/plain").send("Webchat channel not found.");
  const conversationId = queryValue(req.query.conversationId);
  if (!conversationId) return res.status(400).type("text/plain").send("conversationId is required.");
  const messages = await listOutbox(channel.id, conversationId, 0, 500);
  const file = messages.flatMap((message) => message.files).find((entry) => entry.id === req.params.fileId);
  if (!file) return res.status(404).type("text/plain").send("File not found.");
  const path = resolve(file.path);
  const base = resolve(datadir.channels);
  if (!path.startsWith(base) || !existsSync(path)) {
    return res.status(404).type("text/plain").send("File not found.");
  }
  res.set("x-content-type-options", "nosniff");
  res.sendFile(path, { dotfiles: "allow" });
});

function validConversation(value: string): string {
  const id = value.trim();
  if (!/^[A-Za-z0-9_-]{6,80}$/.test(id)) throw new Error("A valid conversationId is required.");
  return id;
}

async function deliverWebchat(
  channel: ChannelRecord,
  conversationId: string,
  text: string,
  files: InboundFile[],
): Promise<void> {
  const id = validConversation(conversationId);
  if (!text.trim() && !files.length) throw new Error("Send a message or a file.");
  await channelManager.handleInbound(channel.id, {
    conversationId: id,
    userId: null,
    userName: "Webchat",
    text,
    files,
  });
}

function parseMultipart(req: Request): Promise<{ conversationId: string; text: string; files: InboundFile[] }> {
  return new Promise((resolvePromise, reject) => {
    const files: InboundFile[] = [];
    let conversationId = "";
    let text = "";
    const bb = busboy({
      headers: req.headers,
      limits: { files: 10, fileSize: 25 * 1024 * 1024, fields: 10 },
    });
    bb.on("field", (name, value) => {
      if (name === "conversationId") conversationId = value;
      if (name === "text") text = value;
    });
    bb.on("file", (_name, stream, info) => {
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("limit", () => reject(new Error(`${info.filename || "File"} is larger than 25 MB.`)));
      stream.on("end", () => {
        files.push({
          name: String(info.filename || "file"),
          mime: info.mimeType || "application/octet-stream",
          data: Buffer.concat(chunks),
        });
      });
    });
    bb.on("close", () => resolvePromise({ conversationId, text, files }));
    bb.on("error", reject);
    req.pipe(bb);
  });
}

// ---- configuration API (mounted after express.json) ------------------

export const channelsRouter = Router();

function secretFields(channel: ChannelRecord): string[] {
  return catalogEntry(channel.kind)
    .fields.filter((field) => field.secret && channel.config[field.key])
    .map((field) => field.key);
}

function maskedConfig(channel: ChannelRecord): Record<string, unknown> {
  const config = { ...channel.config };
  for (const field of catalogEntry(channel.kind).fields) {
    if (field.secret && config[field.key]) config[field.key] = MASK;
  }
  return config;
}

async function view(channel: ChannelRecord) {
  const conversations = await countConversations(channel.id);
  const webhook =
    channel.kind === "whatsapp" || channel.kind === "wechat"
      ? `/api/channels/webhooks/${channel.kind}/${channel.id}`
      : null;
  return {
    id: channel.id,
    kind: channel.kind,
    name: channel.name,
    enabled: channel.enabled,
    config: maskedConfig(channel),
    secretFields: secretFields(channel),
    workspace: channel.workspace,
    agent: channel.agent,
    providerId: channel.providerId,
    modelId: channel.modelId,
    status: channel.status,
    statusMessage: channel.statusMessage,
    createdAt: channel.createdAt,
    updatedAt: channel.updatedAt,
    conversations,
    connected: channelManager.isConnected(channel.id),
    webhookUrl: webhook,
    webchatUrl: channel.kind === "webchat" ? `/api/channels/webchat/${channel.id}/widget` : null,
  };
}

channelsRouter.get("/", async (_req, res, next) => {
  try {
    const channels = await listChannels();
    const views = await Promise.all(channels.map(view));
    res.json({
      channels: views,
      catalog: catalogList(),
      counts: {
        total: views.length,
        enabled: views.filter((channel) => channel.enabled).length,
        connected: views.filter((channel) => channel.connected).length,
      },
    });
  } catch (err) {
    next(err);
  }
});

function validate(kind: ChannelKind, name: string, config: Record<string, unknown>, workspace: string | null): void {
  if (!CHANNEL_KINDS.includes(kind)) throw new Error("Unknown channel kind.");
  if (!name.trim()) throw new Error("A channel name is required.");
  if (workspace && !isAbsolute(workspace)) throw new Error("workspace must be an absolute path.");
  const missing = missingChannelFields(kind, config);
  if (missing.length) throw new Error(`Missing required fields: ${missing.join(", ")}`);
}

channelsRouter.post("/", async (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const kind = body.kind as ChannelKind;
    const name = String(body.name ?? "").trim();
    const config = (body.config ?? {}) as Record<string, unknown>;
    const workspace = typeof body.workspace === "string" && body.workspace.trim() ? body.workspace.trim() : null;
    validate(kind, name, config, workspace);
    const channel = await createChannel({
      kind,
      name,
      config,
      workspace,
      agent: typeof body.agent === "string" && body.agent.trim() ? body.agent.trim() : null,
      providerId: typeof body.providerId === "string" ? body.providerId : null,
      modelId: typeof body.modelId === "string" ? body.modelId : null,
      enabled: body.enabled !== false,
    });
    let error: string | null = null;
    if (channel.enabled) {
      try {
        await channelManager.connect(channel.id);
      } catch (err) {
        error = (err as Error).message;
        log.warn(`channel ${channel.id} created but not connected: ${error}`);
      }
    }
    res.status(201).json({ channel: await view((await getChannel(channel.id))!), error });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

channelsRouter.get("/catalog", (_req, res) => {
  res.json({ catalog: catalogList() });
});

channelsRouter.get("/:id", async (req, res, next) => {
  try {
    const channel = await getChannel(req.params.id);
    if (!channel) return res.status(404).json({ error: "Channel not found" });
    res.json({ channel: await view(channel) });
  } catch (err) {
    next(err);
  }
});

channelsRouter.patch("/:id", async (req, res) => {
  try {
    const channel = await getChannel(req.params.id);
    if (!channel) return res.status(404).json({ error: "Channel not found" });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const incoming = (body.config ?? {}) as Record<string, unknown>;
    const config = { ...channel.config };
    for (const field of catalogEntry(channel.kind).fields) {
      const value = incoming[field.key];
      if (value === undefined) continue;
      if (field.secret && (value === MASK || value === "")) continue;
      config[field.key] = typeof value === "string" ? value.trim() : value;
    }
    for (const [key, value] of Object.entries(incoming)) {
      if (catalogEntry(channel.kind).fields.some((field) => field.key === key)) continue;
      config[key] = value;
    }
    const name = body.name === undefined ? channel.name : String(body.name).trim();
    const workspace =
      body.workspace === undefined
        ? channel.workspace
        : typeof body.workspace === "string" && body.workspace.trim()
          ? body.workspace.trim()
          : null;
    const enabled = body.enabled === undefined ? channel.enabled : body.enabled !== false;
    validate(channel.kind, name, config, workspace);
    const updated = await channelManager.reconfigure(channel.id, {
      name,
      config,
      workspace,
      enabled,
      agent: body.agent === undefined ? channel.agent : typeof body.agent === "string" && body.agent.trim() ? body.agent.trim() : null,
      providerId: body.providerId === undefined ? channel.providerId : typeof body.providerId === "string" ? body.providerId : null,
      modelId: body.modelId === undefined ? channel.modelId : typeof body.modelId === "string" ? body.modelId : null,
    });
    res.json({ channel: await view(updated!) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

channelsRouter.delete("/:id", async (req, res, next) => {
  try {
    const channel = await getChannel(req.params.id);
    if (!channel) return res.status(404).json({ error: "Channel not found" });
    await channelManager.disconnect(channel.id, false);
    await deleteChannel(channel.id);
    await rm(join(datadir.channels, channel.kind, channel.id), { recursive: true, force: true }).catch(() => {});
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

channelsRouter.get("/:id/conversations", async (req, res, next) => {
  try {
    const channel = await getChannel(req.params.id);
    if (!channel) return res.status(404).json({ error: "Channel not found" });
    res.json({ conversations: await listConversations(channel.id) });
  } catch (err) {
    next(err);
  }
});

channelsRouter.post("/:id/connect", async (req, res) => {
  try {
    const channel = await channelManager.connect(req.params.id);
    res.json({ channel: await view(channel) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

channelsRouter.post("/:id/disconnect", async (req, res) => {
  try {
    await channelManager.disconnect(req.params.id, true);
    const channel = await getChannel(req.params.id);
    if (!channel) return res.status(404).json({ error: "Channel not found" });
    res.json({ channel: await view(channel) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

channelsRouter.post("/:id/test", async (req, res) => {
  try {
    await channelManager.test(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/** Kept for the UI: update a channel without reconnecting when only metadata changed. */
channelsRouter.patch("/:id/meta", async (req, res) => {
  try {
    const channel = await updateChannel(req.params.id, req.body ?? {});
    if (!channel) return res.status(404).json({ error: "Channel not found" });
    res.json({ channel: await view(channel) });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});
