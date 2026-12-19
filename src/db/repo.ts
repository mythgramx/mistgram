import { db } from "./index.ts";
import type { ModelInfo } from "../providers/types.ts";

export interface SessionRow {
  id: string;
  title: string;
  workspace: string;
  status: string;
  provider_id: string | null;
  model_id: string | null;
  custom_agent: string | null;
  team_id?: string | null;
  ceo_id?: string | null;
  schedule_id?: string | null;
  channel_id?: string | null;
  created_at: number;
  updated_at: number;
  last_seq: number;
  persisted_seq: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  context_window: number | null;
  context_tokens: number;
  archived: number;
  error: string | null;
}

export interface ProviderRow {
  id: string;
  name: string;
  base_url: string;
  api_key: string | null;
  kind: string;
  models_url: string | null;
  headers: string | null;
  is_custom: number;
  enabled: number;
  reasoning_enabled: number;
  reasoning_effort: string | null;
  created_at: number;
}

export interface ModelRow {
  provider_id: string;
  model_id: string;
  display_name: string | null;
  context_window: number | null;
  max_output: number | null;
  input_price: number | null;
  output_price: number | null;
  vision: number | null;
  reasoning: number | null;
  tools: number | null;
  source: string;
  updated_at: number;
}

export interface ConnectorSettingsRow {
  id: number;
  api_key: string;
  user_id: string;
  sub_agent_access: number;
  updated_at: number;
}

export interface ConnectorRow {
  slug: string;
  allow_sub_agents: number;
  enabled: number;
  connected_account_id: string | null;
  status: string | null;
  connected_at: number | null;
  alias: string | null;
}

export const repo = {
  /** Escape hatch for small writes that do not need a dedicated method. */
  async exec(sql: string, params?: unknown[]) {
    await db.exec(sql, params);
  },

  // ---- settings -------------------------------------------------------
  async getSetting(key: string): Promise<string | null> {
    const row = await db.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", [key]);
    return row?.value ?? null;
  },
  async getJSON<T>(key: string, fallback: T): Promise<T> {
    const raw = await repo.getSetting(key);
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  },
  async setSetting(key: string, value: unknown) {
    await db.exec("INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)", [
      key,
      typeof value === "string" ? value : JSON.stringify(value),
    ]);
  },
  async allSettings(): Promise<Record<string, string>> {
    const rows = await db.all<{ key: string; value: string }>("SELECT key, value FROM settings");
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  },

  // ---- connectors -----------------------------------------------------
  async getConnectorSettings(): Promise<ConnectorSettingsRow | undefined> {
    return db.get<ConnectorSettingsRow>("SELECT * FROM connector_settings WHERE id = 1");
  },
  async upsertConnectorSettings(row: {
    apiKey: string;
    userId: string;
    subAgentAccess: boolean;
    updatedAt: number;
  }) {
    await db.exec(
      `INSERT INTO connector_settings(id, api_key, user_id, sub_agent_access, updated_at)
       VALUES (1,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
         api_key = excluded.api_key,
         user_id = excluded.user_id,
         sub_agent_access = excluded.sub_agent_access,
         updated_at = excluded.updated_at`,
      [row.apiKey, row.userId, row.subAgentAccess ? 1 : 0, row.updatedAt],
    );
  },
  async listConnectors(): Promise<ConnectorRow[]> {
    return db.all<ConnectorRow>("SELECT * FROM connectors ORDER BY slug ASC");
  },
  async upsertConnector(slug: string, row: {
    allowSubAgents: boolean;
    enabled: boolean;
    connectedAccountId: string | null;
    status: string | null;
    connectedAt: number | null;
    alias: string | null;
  }) {
    await db.exec(
      `INSERT INTO connectors(slug, allow_sub_agents, enabled, connected_account_id, status, connected_at, alias)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(slug) DO UPDATE SET
         allow_sub_agents = excluded.allow_sub_agents,
         enabled = excluded.enabled,
         connected_account_id = excluded.connected_account_id,
         status = excluded.status,
         connected_at = excluded.connected_at,
         alias = excluded.alias`,
      [
        slug,
        row.allowSubAgents ? 1 : 0,
        row.enabled ? 1 : 0,
        row.connectedAccountId,
        row.status,
        row.connectedAt,
        row.alias,
      ],
    );
  },
  async deleteConnectors() {
    await db.exec("DELETE FROM connectors");
  },

  // ---- sessions -------------------------------------------------------
  async createSession(row: {
    id: string;
    title: string;
    workspace: string;
    providerId: string | null;
    modelId: string | null;
    customAgent?: string | null;
    scheduleId?: string | null;
    channelId?: string | null;
    contextWindow: number | null;
  }) {
    const now = Date.now();
    await db.exec(
      `INSERT INTO sessions(id,title,workspace,status,provider_id,model_id,custom_agent,schedule_id,channel_id,created_at,updated_at,last_seq,persisted_seq,context_window)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,0,0,?)`,
      [
        row.id,
        row.title,
        row.workspace,
        "idle",
        row.providerId,
        row.modelId,
        row.customAgent ?? null,
        row.scheduleId ?? null,
        row.channelId ?? null,
        now,
        now,
        row.contextWindow,
      ],
    );
  },
  async getSession(id: string): Promise<SessionRow | undefined> {
    return db.get<SessionRow>("SELECT * FROM sessions WHERE id = ?", [id]);
  },
  async listSessions(limit = 300): Promise<SessionRow[]> {
    return db.all<SessionRow>("SELECT * FROM sessions ORDER BY updated_at DESC LIMIT ?", [limit]);
  },
  async updateSession(
    id: string,
    patch: Partial<Pick<SessionRow, "title" | "workspace" | "status" | "provider_id" | "model_id" | "custom_agent" | "context_window" | "archived" | "error">>,
  ) {
    const fields: string[] = [];
    const params: unknown[] = [];
    for (const [k, v] of Object.entries(patch)) {
      fields.push(`${k} = ?`);
      params.push(v);
    }
    if (!fields.length) return;
    fields.push("updated_at = ?");
    params.push(Date.now(), id);
    await db.exec(`UPDATE sessions SET ${fields.join(", ")} WHERE id = ?`, params);
  },
  async deleteSession(id: string) {
    await db.execMany([
      { sql: "DELETE FROM events WHERE session_id = ?", params: [id] },
      { sql: "DELETE FROM uploads WHERE session_id = ?", params: [id] },
      {
        sql: "DELETE FROM context_events WHERE run_id IN (SELECT id FROM context_runs WHERE session_id = ?)",
        params: [id],
      },
      { sql: "DELETE FROM context_runs WHERE session_id = ?", params: [id] },
      {
        sql: "DELETE FROM team_agent_events WHERE chat_agent_id IN (SELECT id FROM team_agent_chats WHERE chat_id = ?)",
        params: [id],
      },
      { sql: "DELETE FROM team_agent_chats WHERE chat_id = ?", params: [id] },
      { sql: "DELETE FROM team_chats WHERE id = ?", params: [id] },
      { sql: "DELETE FROM ceo_chats WHERE id = ?", params: [id] },
      { sql: "DELETE FROM channel_conversations WHERE session_id = ?", params: [id] },
      { sql: "DELETE FROM sessions WHERE id = ?", params: [id] },
    ]);
  },
  async markRunningInterrupted(): Promise<string[]> {
    const rows = await db.all<{ id: string }>("SELECT id FROM sessions WHERE status = 'running'");
    if (!rows.length) return [];
    await db.exec("UPDATE sessions SET status = 'interrupted', updated_at = ? WHERE status = 'running'", [Date.now()]);
    return rows.map((r) => r.id);
  },
  async getEvents(sessionId: string, afterSeq = 0, limit = 100_000) {
    return db.all<{ seq: number; type: string; data: string; ts: number }>(
      "SELECT seq, type, data, ts FROM events WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
      [sessionId, afterSeq, limit],
    );
  },
  async deleteEvents(sessionId: string, ranges: { start: number; end: number }[]) {
    if (!ranges.length) return;
    await db.execMany(
      ranges.map((range) => ({
        sql: "DELETE FROM events WHERE session_id = ? AND seq >= ? AND seq < ?",
        params: [sessionId, range.start, range.end],
      })),
    );
  },
  async searchEvents(query: string, limit = 200, sessionId?: string) {
    const escaped = query.replace(/[\\%_]/g, (match) => `\\${match}`);
    const params: (string | number)[] = [`%${escaped}%`];
    const filter = sessionId ? " AND e.session_id = ?" : "";
    if (sessionId) params.push(sessionId);
    params.push(limit);
    return db.all<{ session_id: string; seq: number; type: string; data: string; ts: number; title: string }>(
      `SELECT e.session_id, e.seq, e.type, e.data, e.ts, s.title
       FROM events e JOIN sessions s ON s.id = e.session_id
       WHERE e.data LIKE ? ESCAPE '\\'${filter}
       ORDER BY e.ts DESC LIMIT ?`,
      params,
    );
  },

  // ---- providers ------------------------------------------------------
  async listProviders(): Promise<ProviderRow[]> {
    return db.all<ProviderRow>("SELECT * FROM providers ORDER BY created_at ASC");
  },
  async getProvider(id: string): Promise<ProviderRow | undefined> {
    return db.get<ProviderRow>("SELECT * FROM providers WHERE id = ?", [id]);
  },
  async upsertProvider(row: {
    id: string;
    name: string;
    baseUrl: string;
    apiKey?: string | null;
    kind?: string;
    modelsUrl?: string | null;
    headers?: Record<string, string> | null;
    isCustom: boolean;
    enabled?: boolean;
    reasoningEnabled?: boolean;
    reasoningEffort?: string | null;
  }) {
    const existing = await repo.getProvider(row.id);
    const headers =
      row.headers === undefined ? existing?.headers ?? null : row.headers ? JSON.stringify(row.headers) : null;
    const reasoningEnabled = row.reasoningEnabled === undefined ? existing?.reasoning_enabled === 1 : row.reasoningEnabled;
    const reasoningEffort = row.reasoningEffort === undefined ? existing?.reasoning_effort ?? null : row.reasoningEffort;
    await db.exec(
      `INSERT INTO providers(id,name,base_url,api_key,kind,models_url,headers,is_custom,enabled,reasoning_enabled,reasoning_effort,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name, base_url = excluded.base_url,
         api_key = excluded.api_key, kind = excluded.kind,
         models_url = excluded.models_url, headers = excluded.headers,
         is_custom = excluded.is_custom, enabled = excluded.enabled,
         reasoning_enabled = excluded.reasoning_enabled,
         reasoning_effort = excluded.reasoning_effort`,
      [
        row.id,
        row.name,
        row.baseUrl,
        row.apiKey ?? existing?.api_key ?? null,
        row.kind ?? existing?.kind ?? "openai",
        row.modelsUrl ?? null,
        headers,
        row.isCustom ? 1 : 0,
        row.enabled === false ? 0 : 1,
        reasoningEnabled ? 1 : 0,
        reasoningEffort?.trim() || null,
        existing?.created_at ?? Date.now(),
      ],
    );
  },
  async setProviderEnabled(id: string, enabled: boolean) {
    await db.exec("UPDATE providers SET enabled = ? WHERE id = ?", [enabled ? 1 : 0, id]);
  },
  async deleteProvider(id: string) {
    await db.execMany([
      { sql: "DELETE FROM providers WHERE id = ?", params: [id] },
      { sql: "DELETE FROM models WHERE provider_id = ?", params: [id] },
    ]);
  },

  // ---- models ---------------------------------------------------------
  async listModels(providerId: string): Promise<ModelRow[]> {
    return db.all<ModelRow>("SELECT * FROM models WHERE provider_id = ? ORDER BY model_id ASC", [providerId]);
  },
  async replaceModels(providerId: string, models: ModelInfo[]) {
    const now = Date.now();
    const statements: { sql: string; params?: unknown[] }[] = [
      { sql: "DELETE FROM models WHERE provider_id = ? AND source NOT IN ('manual','override')", params: [providerId] },
    ];
    for (const m of models) {
      statements.push({
        sql: `INSERT INTO models(provider_id,model_id,display_name,context_window,max_output,input_price,output_price,vision,reasoning,tools,source,updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
              ON CONFLICT(provider_id,model_id) DO UPDATE SET
                display_name = excluded.display_name,
                context_window = COALESCE(models.context_window, excluded.context_window),
                max_output = COALESCE(models.max_output, excluded.max_output),
                input_price = COALESCE(models.input_price, excluded.input_price),
                output_price = COALESCE(models.output_price, excluded.output_price),
                vision = COALESCE(models.vision, excluded.vision),
                reasoning = COALESCE(models.reasoning, excluded.reasoning),
                tools = COALESCE(models.tools, excluded.tools),
                updated_at = excluded.updated_at`,
        params: [
          providerId,
          m.id,
          m.name ?? m.id,
          m.contextWindow ?? null,
          m.maxOutput ?? null,
          m.inputPrice ?? null,
          m.outputPrice ?? null,
          m.vision === null || m.vision === undefined ? null : m.vision ? 1 : 0,
          m.reasoning === null || m.reasoning === undefined ? null : m.reasoning ? 1 : 0,
          m.tools === null || m.tools === undefined ? null : m.tools ? 1 : 0,
          m.source ?? "auto",
          now,
        ],
      });
    }
    await db.execMany(statements);
  },
  async setModelOverride(providerId: string, modelId: string, patch: { contextWindow?: number | null; vision?: boolean | null; maxOutput?: number | null }) {
    const existing = await db.get<ModelRow>("SELECT * FROM models WHERE provider_id = ? AND model_id = ?", [providerId, modelId]);
    const now = Date.now();
    if (!existing) {
      await db.exec(
        `INSERT INTO models(provider_id,model_id,display_name,context_window,max_output,vision,source,updated_at)
         VALUES (?,?,?,?,?,?,'manual',?)`,
        [providerId, modelId, modelId, patch.contextWindow ?? null, patch.maxOutput ?? null, patch.vision === undefined || patch.vision === null ? null : patch.vision ? 1 : 0, now],
      );
      return;
    }
    const nextSource = existing.source === "manual" ? "manual" : "override";
    await db.exec(
      `UPDATE models SET context_window = ?, max_output = ?, vision = ?, source = ?, updated_at = ?
       WHERE provider_id = ? AND model_id = ?`,
      [
        patch.contextWindow ?? existing.context_window,
        patch.maxOutput ?? existing.max_output,
        patch.vision === undefined || patch.vision === null ? existing.vision : patch.vision ? 1 : 0,
        nextSource,
        now,
        providerId,
        modelId,
      ],
    );
  },
  /** Create or update a user-defined model. Manual rows survive model refreshes. */
  async addManualModel(
    providerId: string,
    model: { id: string; name?: string | null; contextWindow: number; maxOutput: number; vision: boolean },
  ) {
    const now = Date.now();
    await db.exec(
      `INSERT INTO models(provider_id,model_id,display_name,context_window,max_output,vision,source,updated_at)
       VALUES (?,?,?,?,?,?,'manual',?)
       ON CONFLICT(provider_id,model_id) DO UPDATE SET
         display_name = excluded.display_name,
         context_window = excluded.context_window,
         max_output = excluded.max_output,
         vision = excluded.vision,
         source = 'manual',
         updated_at = excluded.updated_at`,
      [
        providerId,
        model.id,
        model.name?.trim() || model.id,
        model.contextWindow,
        model.maxOutput,
        model.vision ? 1 : 0,
        now,
      ],
    );
  },
  async deleteManualModel(providerId: string, modelId: string) {
    await db.exec("DELETE FROM models WHERE provider_id = ? AND model_id = ? AND source = 'manual'", [providerId, modelId]);
  },
  async searchModels(q: string, limit = 60) {
    const like = `%${q.toLowerCase()}%`;
    return db.all<ModelRow>(
      `SELECT * FROM models WHERE lower(model_id) LIKE ? OR lower(display_name) LIKE ? OR lower(provider_id) LIKE ?
       ORDER BY model_id ASC LIMIT ?`,
      [like, like, like, limit],
    );
  },
};
