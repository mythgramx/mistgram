import type {
  AuthField,
  ComposioConnectedAccount,
  ComposioTool,
  ComposioToolkit,
  ToolkitAuthInfo,
} from "./types.ts";

const DEFAULT_BASE_URL = "https://backend.composio.dev/api/v3.1";
const REQUEST_TIMEOUT_MS = 30_000;

export class ComposioError extends Error {
  status: number;
  body: unknown;

  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = "ComposioError";
    this.status = status;
    this.body = body;
  }
}

export function composioBaseUrl(): string {
  return (process.env.COMPOSIO_API_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
}

async function request<T>(apiKey: string, path: string, options: RequestOptions = {}): Promise<T> {
  if (!apiKey.trim()) throw new ComposioError("Composio API key is not configured.", 401, null);
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    : AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const res = await fetch(`${composioBaseUrl()}${path}`, {
    method: options.method ?? "GET",
    headers: {
      "x-api-key": apiKey.trim(),
      "content-type": "application/json",
      accept: "application/json",
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal,
  });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const detail =
      (data as { error?: { message?: string }; message?: string } | null)?.error?.message ??
      (data as { message?: string } | null)?.message ??
      `${res.status} ${res.statusText}`;
    throw new ComposioError(`Composio API error: ${detail}`, res.status, data);
  }
  return data as T;
}

interface Page<T> {
  items?: T[];
  next_cursor?: string | null;
}

async function paginate<T>(
  apiKey: string,
  path: string,
  params: Record<string, string | string[]>,
): Promise<T[]> {
  const out: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (Array.isArray(value)) value.forEach((item) => query.append(key, item));
      else query.set(key, value);
    }
    if (cursor) query.set("cursor", cursor);
    const data = await request<Page<T>>(apiKey, `${path}?${query.toString()}`);
    out.push(...(data.items ?? []));
    const next = data.next_cursor ?? undefined;
    if (!next || seen.has(next)) return out;
    seen.add(next);
    cursor = next;
  }
}

interface RawToolkit {
  slug?: string;
  name?: string;
  auth_schemes?: string[];
  composio_managed_auth_schemes?: string[];
  meta?: {
    description?: string;
    logo?: string;
    app_url?: string;
    categories?: { id?: string; name?: string }[];
    tools_count?: number;
  };
}

function mapToolkit(raw: RawToolkit): ComposioToolkit {
  const meta = raw.meta ?? {};
  return {
    slug: String(raw.slug ?? ""),
    name: String(raw.name ?? raw.slug ?? ""),
    description: String(meta.description ?? ""),
    logo: meta.logo ? String(meta.logo) : null,
    appUrl: meta.app_url ? String(meta.app_url) : null,
    categories: (meta.categories ?? [])
      .map((category) => ({ id: String(category.id ?? ""), name: String(category.name ?? "") }))
      .filter((category) => category.name),
    toolsCount: Number(meta.tools_count ?? 0),
    authSchemes: (raw.auth_schemes ?? []).map(String),
    managedAuthSchemes: (raw.composio_managed_auth_schemes ?? []).map(String),
  };
}

const OAUTH_SCHEME_PRIORITY = ["OAUTH2", "OAUTH1", "DCR_OAUTH", "CIMD_OAUTH", "S2S_OAUTH2"];

export function isOAuthScheme(scheme: string | null | undefined): boolean {
  return String(scheme ?? "").toLowerCase().includes("oauth");
}

export function pickOAuthScheme(schemes: string[] | null | undefined): string | null {
  const values = (schemes ?? []).map((scheme) => String(scheme));
  for (const preferred of OAUTH_SCHEME_PRIORITY) {
    const match = values.find((scheme) => scheme.toUpperCase() === preferred);
    if (match) return match;
  }
  return values.find(isOAuthScheme) ?? null;
}

/** A connector is usable here only when it supports an OAuth-style authorization flow. */
export function isOAuthToolkit(raw: RawToolkit): boolean {
  const schemes = [...(raw.auth_schemes ?? []), ...(raw.composio_managed_auth_schemes ?? [])];
  return schemes.some(isOAuthScheme);
}

/** Fetch every OAuth-compatible toolkit in the project catalog, following every cursor. */
export async function fetchOAuthToolkits(apiKey: string, search?: string): Promise<ComposioToolkit[]> {
  const params: Record<string, string> = { limit: "1000" };
  if (search?.trim()) params.search = search.trim();
  const raw = await paginate<RawToolkit>(apiKey, "/toolkits", params);
  const seen = new Set<string>();
  const out: ComposioToolkit[] = [];
  for (const item of raw) {
    if (!item.slug || !isOAuthToolkit(item)) continue;
    if (seen.has(item.slug)) continue;
    seen.add(item.slug);
    out.push(mapToolkit(item));
  }
  return out;
}

interface RawConnectedAccount {
  id?: string;
  toolkit?: { slug?: string };
  status?: string;
  user_id?: string;
  alias?: string;
  created_at?: string;
}

function mapConnectedAccount(raw: RawConnectedAccount): ComposioConnectedAccount {
  return {
    id: String(raw.id ?? ""),
    toolkitSlug: String(raw.toolkit?.slug ?? ""),
    status: String(raw.status ?? "").toUpperCase(),
    userId: raw.user_id ? String(raw.user_id) : null,
    alias: raw.alias ? String(raw.alias) : null,
    createdAt: raw.created_at ? String(raw.created_at) : null,
  };
}

export async function fetchConnectedAccounts(apiKey: string, userId?: string): Promise<ComposioConnectedAccount[]> {
  const params: Record<string, string | string[]> = { limit: "1000" };
  if (userId) params.user_ids = [userId];
  const raw = await paginate<RawConnectedAccount>(apiKey, "/connected_accounts", params);
  return raw.map(mapConnectedAccount).filter((account) => account.id && account.toolkitSlug);
}

export async function getConnectedAccount(apiKey: string, id: string): Promise<ComposioConnectedAccount | null> {
  try {
    const raw = await request<RawConnectedAccount>(apiKey, `/connected_accounts/${encodeURIComponent(id)}`);
    return mapConnectedAccount(raw);
  } catch (err) {
    if (err instanceof ComposioError && err.status === 404) return null;
    throw err;
  }
}

interface RawAuthConfig {
  id?: string;
  auth_scheme?: string;
  status?: string;
  is_composio_managed?: boolean;
}

interface RawAuthField {
  name?: string;
  displayName?: string;
  type?: string;
  required?: boolean;
  description?: string;
  default?: unknown;
  is_secret?: boolean;
}

interface RawAuthConfigDetails {
  mode?: string;
  fields?: {
    auth_config_creation?: {
      required?: RawAuthField[];
      optional?: RawAuthField[];
    };
  };
}

interface RawToolkitDetail {
  auth_config_details?: RawAuthConfigDetails[];
  composio_managed_auth?: { mode?: string; is_default?: boolean }[];
  auth_guide_url?: string | null;
  docs_url?: string | null;
}

function mapAuthField(raw: RawAuthField): AuthField {
  const name = String(raw.name ?? "");
  const fallback = raw.default === undefined || raw.default === null ? null : String(raw.default);
  return {
    name,
    label: String(raw.displayName ?? name),
    type: String(raw.type ?? "string"),
    required: Boolean(raw.required) && !fallback,
    description: String(raw.description ?? ""),
    default: fallback,
    secret:
      Boolean(raw.is_secret) ||
      /secret|bearer|password|api[_ -]?key/i.test(`${name} ${raw.description ?? ""}`) ||
      (/token/i.test(name) && !/url|uri/i.test(name)),
  };
}

/**
 * Describe the OAuth credentials a toolkit needs. Composio-managed apps connect with no input;
 * custom OAuth apps expose the fields required to create their auth config.
 */
export async function fetchToolkitAuthInfo(apiKey: string, toolkit: ComposioToolkit): Promise<ToolkitAuthInfo> {
  const raw = await request<RawToolkitDetail>(apiKey, `/toolkits/${encodeURIComponent(toolkit.slug)}`);
  const managedScheme = pickOAuthScheme(toolkit.managedAuthSchemes);
  const managed = Boolean(managedScheme);
  const details = Array.isArray(raw.auth_config_details) ? raw.auth_config_details : [];
  const customScheme = pickOAuthScheme(toolkit.authSchemes) ?? pickOAuthScheme(details.map((detail) => String(detail.mode ?? "")));
  const authScheme = managed ? managedScheme : customScheme;
  const detail =
    details.find((item) => String(item.mode ?? "").toUpperCase() === String(authScheme ?? "").toUpperCase()) ??
    details.find((item) => isOAuthScheme(item.mode)) ??
    null;
  const creation = detail?.fields?.auth_config_creation ?? {};
  const fields = [...(creation.required ?? []), ...(creation.optional ?? [])]
    .map(mapAuthField)
    .filter((field) => field.name);
  return {
    slug: toolkit.slug,
    managed,
    authScheme,
    fields: managed ? [] : fields,
    hintUrl: raw.auth_guide_url || raw.docs_url || null,
  };
}

export class AuthCredentialsRequiredError extends Error {
  info: ToolkitAuthInfo;

  constructor(info: ToolkitAuthInfo) {
    super(`“${info.slug}” needs your own OAuth app credentials before it can connect.`);
    this.name = "AuthCredentialsRequiredError";
    this.info = info;
  }
}

async function listAuthConfigs(apiKey: string, toolkitSlug: string): Promise<RawAuthConfig[]> {
  const query = new URLSearchParams({
    toolkit_slug: toolkitSlug,
    show_disabled: "false",
    limit: "200",
  });
  const data = await request<{ items?: RawAuthConfig[] }>(apiKey, `/auth_configs?${query.toString()}`);
  return data.items ?? [];
}

/** Find (or create) the auth config used by the Connect Link. */
export async function ensureAuthConfig(
  apiKey: string,
  toolkit: ComposioToolkit,
  credentials: Record<string, string> = {},
): Promise<string> {
  const managedScheme = pickOAuthScheme(toolkit.managedAuthSchemes);
  const preferred = managedScheme ?? pickOAuthScheme(toolkit.authSchemes);
  const configs = await listAuthConfigs(apiKey, toolkit.slug);
  const usable = configs.filter(
    (config) =>
      config.id &&
      config.status !== "DISABLED" &&
      isOAuthScheme(config.auth_scheme) &&
      (config.is_composio_managed || String(config.auth_scheme ?? "").toUpperCase() === String(preferred ?? "").toUpperCase()),
  );
  if (usable[0]?.id) return usable[0].id;

  if (managedScheme) {
    try {
      const created = await request<{ auth_config?: { id?: string } }>(apiKey, "/auth_configs", {
        method: "POST",
        body: { toolkit: { slug: toolkit.slug }, auth_config: { type: "use_composio_managed_auth" } },
      });
      if (created.auth_config?.id) return created.auth_config.id;
    } catch (err) {
      // A concurrent connect may have created it; fall through and look it up again.
      if (!(err instanceof ComposioError) || ![400, 409].includes(err.status)) throw err;
    }
  } else {
    const info = await fetchToolkitAuthInfo(apiKey, toolkit);
    if (!info.authScheme) {
      throw new Error(`Composio has no OAuth auth config for “${toolkit.slug}”.`);
    }
    const missing = info.fields.filter((field) => field.required && !String(credentials[field.name] ?? "").trim());
    if (missing.length) throw new AuthCredentialsRequiredError(info);
    const clean = Object.fromEntries(
      Object.entries(credentials)
        .map(([key, value]) => [key, String(value ?? "").trim()])
        .filter(([, value]) => value),
    );
    try {
      const created = await request<{ auth_config?: { id?: string } }>(apiKey, "/auth_configs", {
        method: "POST",
        body: {
          toolkit: { slug: toolkit.slug },
          auth_config: { type: "use_custom_auth", authScheme: info.authScheme, credentials: clean },
        },
      });
      if (created.auth_config?.id) return created.auth_config.id;
    } catch (err) {
      if (err instanceof ComposioError && err.status === 400 && info.fields.some((field) => field.required)) {
        throw new AuthCredentialsRequiredError(info);
      }
      if (!(err instanceof ComposioError) || ![400, 409].includes(err.status)) throw err;
    }
  }

  const again = (await listAuthConfigs(apiKey, toolkit.slug)).find(
    (config) => config.id && config.status !== "DISABLED" && isOAuthScheme(config.auth_scheme),
  );
  if (again?.id) return again.id;
  throw new Error(`Composio has no OAuth auth config for “${toolkit.slug}”.`);
}

export interface ConnectLink {
  url: string;
  connectedAccountId: string | null;
  linkToken: string | null;
}

export async function createConnectLink(
  apiKey: string,
  authConfigId: string,
  userId: string,
): Promise<ConnectLink> {
  const data = await request<{
    redirect_url?: string;
    connected_account_id?: string;
    link_token?: string;
  }>(apiKey, "/connected_accounts/link", {
    method: "POST",
    body: { auth_config_id: authConfigId, user_id: userId },
  });
  if (!data.redirect_url) throw new Error("Composio did not return a connection URL.");
  return {
    url: data.redirect_url,
    connectedAccountId: data.connected_account_id ? String(data.connected_account_id) : null,
    linkToken: data.link_token ? String(data.link_token) : null,
  };
}

export async function deleteConnectedAccount(apiKey: string, id: string): Promise<void> {
  try {
    await request(apiKey, `/connected_accounts/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch (err) {
    if (err instanceof ComposioError && err.status === 404) return;
    throw err;
  }
}

interface RawTool {
  slug?: string;
  name?: string;
  description?: string;
  toolkit?: { slug?: string };
  input_parameters?: Record<string, unknown>;
}

export async function fetchToolkitTools(apiKey: string, toolkitSlug: string): Promise<ComposioTool[]> {
  const raw = await paginate<RawTool>(apiKey, "/tools", {
    toolkit_slug: toolkitSlug,
    limit: "1000",
    toolkit_versions: "latest",
  });
  return raw
    .filter((tool) => tool.slug)
    .map((tool) => ({
      slug: String(tool.slug),
      name: String(tool.name ?? tool.slug),
      description: String(tool.description ?? ""),
      toolkitSlug: String(tool.toolkit?.slug ?? toolkitSlug),
      inputParameters: tool.input_parameters ?? {},
    }));
}

/** Convert Composio's `input_parameters` map into a JSON Schema object for native tool calling. */
export function inputParametersToSchema(parameters: Record<string, unknown>): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [key, value] of Object.entries(parameters ?? {})) {
    const spec = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    const property: Record<string, unknown> = {};
    if (typeof spec.type === "string") property.type = spec.type;
    else if (spec.properties) property.type = "object";
    else if (spec.items) property.type = "array";
    else if (!spec.anyOf && !spec.oneOf) property.type = "string";
    for (const field of [
      "description",
      "enum",
      "items",
      "properties",
      "default",
      "format",
      "minimum",
      "maximum",
      "minLength",
      "maxLength",
      "pattern",
      "anyOf",
      "oneOf",
      "additionalProperties",
      "uniqueItems",
      "minItems",
      "maxItems",
    ]) {
      if (spec[field] !== undefined) property[field] = spec[field];
    }
    if (Array.isArray(spec.required)) property.required = spec.required;
    properties[key] = property;
    if (spec.required === true) required.push(key);
  }
  return {
    type: "object",
    properties,
    ...(required.length ? { required } : {}),
    additionalProperties: false,
  };
}

export async function runComposioTool(
  apiKey: string,
  toolSlug: string,
  args: Record<string, unknown>,
  userId: string,
  connectedAccountId?: string | null,
): Promise<string> {
  const data = await request<{ data?: unknown; error?: unknown; successful?: boolean }>(
    apiKey,
    `/tools/execute/${encodeURIComponent(toolSlug)}`,
    {
      method: "POST",
      body: {
        arguments: args,
        user_id: userId,
        version: "latest",
        ...(connectedAccountId ? { connected_account_id: connectedAccountId } : {}),
      },
    },
  );
  if (data?.successful === false || data?.error) {
    const message = typeof data.error === "string" ? data.error : JSON.stringify(data.error);
    throw new Error(message || `${toolSlug} failed.`);
  }
  return typeof data?.data === "string" ? data.data : JSON.stringify(data?.data ?? data, null, 2);
}
