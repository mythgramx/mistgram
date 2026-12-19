import { db } from "../db/index.ts";
import { newId } from "../util/ids.ts";
import { Mutex } from "../util/async.ts";
import { CHANNEL_KINDS, CHANNEL_STATUSES, type ChannelConversation, type ChannelKind, type ChannelRecord, type ChannelStatus } from "./types.ts";

interface ChannelRow {
  id: string;
  kind: string;
  name: string;
  enabled: number;
  config: string;
  workspace: string | null;
  agent: string | null;
  provider_id: string | null;
  model_id: string | null;
  status: string;
  status_message: string | null;
  created_at: number;
  updated_at: number;
}

interface ConversationRow {
  channel_id: string;
  conversation_id: string;
  session_id: string;
  workspace: string | null;
  last_delivered_seq: number;
  updated_at: number;
}

interface OutboxRow {
  seq: number;
  text: string;
  files: string;
  created_at: number;
}

const outboxLock = new Mutex();

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function recordFromRow(row: ChannelRow): ChannelRecord {
  return {
    id: row.id,
    kind: (CHANNEL_KINDS.includes(row.kind as ChannelKind) ? row.kind : "webchat") as ChannelKind,
    name: row.name,
    enabled: row.enabled === 1,
    config: parseJson<Record<string, unknown>>(row.config, {}),
    workspace: row.workspace,
    agent: row.agent,
    providerId: row.provider_id,
    modelId: row.model_id,
    status: (CHANNEL_STATUSES.includes(row.status as ChannelStatus) ? row.status : "disconnected") as ChannelStatus,
    statusMessage: row.status_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function conversationFromRow(row: ConversationRow): ChannelConversation {
  return {
    channelId: row.channel_id,
    conversationId: row.conversation_id,
    sessionId: row.session_id,
    workspace: row.workspace,
    lastDeliveredSeq: row.last_delivered_seq,
    updatedAt: row.updated_at,
  };
}

export async function listChannels(): Promise<ChannelRecord[]> {
  const rows = await db.all<ChannelRow>("SELECT * FROM channels ORDER BY created_at ASC");
  return rows.map(recordFromRow);
}

export async function getChannel(id: string): Promise<ChannelRecord | null> {
  const row = await db.get<ChannelRow>("SELECT * FROM channels WHERE id = ?", [id]);
  return row ? recordFromRow(row) : null;
}

export async function createChannel(input: {
  kind: ChannelKind;
  name: string;
  config: Record<string, unknown>;
  workspace?: string | null;
  agent?: string | null;
  providerId?: string | null;
  modelId?: string | null;
  enabled?: boolean;
}): Promise<ChannelRecord> {
  const id = newId("chan");
  const now = Date.now();
  await db.exec(
    `INSERT INTO channels(id,kind,name,enabled,config,workspace,agent,provider_id,model_id,status,status_message,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,'disconnected',NULL,?,?)`,
    [
      id,
      input.kind,
      input.name,
      input.enabled === false ? 0 : 1,
      JSON.stringify(input.config ?? {}),
      input.workspace ?? null,
      input.agent ?? null,
      input.providerId ?? null,
      input.modelId ?? null,
      now,
      now,
    ],
  );
  return (await getChannel(id))!;
}

export async function updateChannel(
  id: string,
  patch: {
    name?: string;
    enabled?: boolean;
    config?: Record<string, unknown>;
    workspace?: string | null;
    agent?: string | null;
    providerId?: string | null;
    modelId?: string | null;
  },
): Promise<ChannelRecord | null> {
  const fields: string[] = [];
  const params: unknown[] = [];
  const add = (column: string, value: unknown) => {
    fields.push(`${column} = ?`);
    params.push(value);
  };
  if (patch.name !== undefined) add("name", patch.name);
  if (patch.enabled !== undefined) add("enabled", patch.enabled ? 1 : 0);
  if (patch.config !== undefined) add("config", JSON.stringify(patch.config));
  if (patch.workspace !== undefined) add("workspace", patch.workspace);
  if (patch.agent !== undefined) add("agent", patch.agent);
  if (patch.providerId !== undefined) add("provider_id", patch.providerId);
  if (patch.modelId !== undefined) add("model_id", patch.modelId);
  if (!fields.length) return getChannel(id);
  fields.push("updated_at = ?");
  params.push(Date.now(), id);
  await db.exec(`UPDATE channels SET ${fields.join(", ")} WHERE id = ?`, params);
  return getChannel(id);
}

export async function setChannelStatus(id: string, status: ChannelStatus, message?: string | null): Promise<void> {
  await db.exec("UPDATE channels SET status = ?, status_message = ?, updated_at = ? WHERE id = ?", [
    status,
    message ?? null,
    Date.now(),
    id,
  ]);
}

export async function deleteChannel(id: string): Promise<void> {
  await db.execMany([
    { sql: "DELETE FROM channel_conversations WHERE channel_id = ?", params: [id] },
    { sql: "DELETE FROM channel_state WHERE channel_id = ?", params: [id] },
    { sql: "DELETE FROM channel_outbox WHERE channel_id = ?", params: [id] },
    { sql: "DELETE FROM channels WHERE id = ?", params: [id] },
  ]);
}

// ---- conversation links ------------------------------------------------

export async function getConversation(channelId: string, conversationId: string): Promise<ChannelConversation | null> {
  const row = await db.get<ConversationRow>(
    "SELECT * FROM channel_conversations WHERE channel_id = ? AND conversation_id = ?",
    [channelId, conversationId],
  );
  return row ? conversationFromRow(row) : null;
}

export async function linkConversation(input: {
  channelId: string;
  conversationId: string;
  sessionId: string;
  workspace?: string | null;
}): Promise<void> {
  await db.exec(
    `INSERT INTO channel_conversations(channel_id,conversation_id,session_id,workspace,last_delivered_seq,updated_at)
     VALUES (?,?,?,?,0,?)
     ON CONFLICT(channel_id, conversation_id) DO UPDATE SET
       session_id = excluded.session_id,
       workspace = excluded.workspace,
       last_delivered_seq = 0,
       updated_at = excluded.updated_at`,
    [input.channelId, input.conversationId, input.sessionId, input.workspace ?? null, Date.now()],
  );
}

export async function unlinkConversation(channelId: string, conversationId: string): Promise<void> {
  await db.exec("DELETE FROM channel_conversations WHERE channel_id = ? AND conversation_id = ?", [
    channelId,
    conversationId,
  ]);
}

export async function setConversationWorkspace(
  channelId: string,
  conversationId: string,
  workspace: string,
): Promise<void> {
  await db.exec(
    "UPDATE channel_conversations SET workspace = ?, updated_at = ? WHERE channel_id = ? AND conversation_id = ?",
    [workspace, Date.now(), channelId, conversationId],
  );
}

export async function markDelivered(channelId: string, conversationId: string, seq: number): Promise<void> {
  await db.exec(
    "UPDATE channel_conversations SET last_delivered_seq = ?, updated_at = ? WHERE channel_id = ? AND conversation_id = ?",
    [seq, Date.now(), channelId, conversationId],
  );
}

export async function listConversations(channelId: string): Promise<ChannelConversation[]> {
  const rows = await db.all<ConversationRow>(
    "SELECT * FROM channel_conversations WHERE channel_id = ? ORDER BY updated_at DESC",
    [channelId],
  );
  return rows.map(conversationFromRow);
}

export async function countConversations(channelId: string): Promise<number> {
  const row = await db.get<{ count: number }>(
    "SELECT COUNT(*) AS count FROM channel_conversations WHERE channel_id = ?",
    [channelId],
  );
  return Number(row?.count ?? 0);
}


// ---- adapter cursors ---------------------------------------------------

export async function getChannelState(channelId: string, key: string): Promise<string | null> {
  const row = await db.get<{ value: string }>(
    "SELECT value FROM channel_state WHERE channel_id = ? AND key = ?",
    [channelId, key],
  );
  return row?.value ?? null;
}

export async function setChannelState(channelId: string, key: string, value: string): Promise<void> {
  await db.exec(
    "INSERT INTO channel_state(channel_id,key,value) VALUES (?,?,?) ON CONFLICT(channel_id, key) DO UPDATE SET value = excluded.value",
    [channelId, key, value],
  );
}

// ---- webchat outbox ----------------------------------------------------

export async function appendOutbox(input: {
  channelId: string;
  conversationId: string;
  text: string;
  files: { id: string; name: string; mime: string; url: string; path: string }[];
}): Promise<number> {
  return outboxLock.run(async () => {
    const row = await db.get<{ seq: number | null }>(
      "SELECT MAX(seq) AS seq FROM channel_outbox WHERE channel_id = ? AND conversation_id = ?",
      [input.channelId, input.conversationId],
    );
    const seq = Number(row?.seq ?? 0) + 1;
    await db.exec(
      "INSERT INTO channel_outbox(channel_id,conversation_id,seq,text,files,created_at) VALUES (?,?,?,?,?,?)",
      [input.channelId, input.conversationId, seq, input.text, JSON.stringify(input.files), Date.now()],
    );
    if (seq > 200) {
      await db.exec(
        "DELETE FROM channel_outbox WHERE channel_id = ? AND conversation_id = ? AND seq <= ?",
        [input.channelId, input.conversationId, seq - 200],
      );
    }
    return seq;
  });
}

export async function listOutbox(
  channelId: string,
  conversationId: string,
  afterSeq = 0,
  limit = 100,
): Promise<{ seq: number; text: string; files: { id: string; name: string; mime: string; url: string; path: string }[]; createdAt: number }[]> {
  const rows = await db.all<OutboxRow>(
    "SELECT seq, text, files, created_at FROM channel_outbox WHERE channel_id = ? AND conversation_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
    [channelId, conversationId, afterSeq, limit],
  );
  return rows.map((row) => ({
    seq: row.seq,
    text: row.text,
    files: parseJson(row.files, []),
    createdAt: row.created_at,
  }));
}
