import { createHash, randomBytes } from "node:crypto";
import { createLogger } from "../util/logger.ts";
import { getOAuth, saveOAuth } from "./store.ts";
import type { McpOAuthRecord, McpServerRecord } from "./types.ts";

const log = createLogger("mcp-oauth");
const STATE_TTL_MS = 10 * 60 * 1000;
const DISCOVERY_TIMEOUT_MS = 15_000;

interface ProtectedResourceMetadata {
  resource?: string;
  authorization_servers?: string[];
  scopes_supported?: string[];
}

interface AuthorizationServerMetadata {
  issuer?: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  registration_endpoint?: string;
  scopes_supported?: string[];
  code_challenge_methods_supported?: string[];
}

interface PendingAuthorization {
  serverId: string;
  verifier: string;
  redirectUri: string;
  resource: string;
  createdAt: number;
}

const pending = new Map<string, PendingAuthorization>();

export interface OAuthDiscovery {
  authorizationServer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string | null;
  resource: string;
  scopes: string[];
}

function base64url(buffer: Buffer): string {
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T | null> {
  try {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
      headers: { accept: "application/json", ...init?.headers },
    });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

/** RFC 9728 / RFC 8414 discovery. */
export async function discover(serverUrl: string, wwwAuthenticate?: string | null): Promise<OAuthDiscovery> {
  const server = new URL(serverUrl);
  const candidates: string[] = [];
  const headerUrl = wwwAuthenticate?.match(/resource_metadata="([^"]+)"/)?.[1];
  if (headerUrl) candidates.push(headerUrl);
  candidates.push(new URL(`/.well-known/oauth-protected-resource${server.pathname}`, server.origin).toString());
  candidates.push(new URL("/.well-known/oauth-protected-resource", server.origin).toString());

  let resource: ProtectedResourceMetadata | null = null;
  for (const candidate of candidates) {
    resource = await fetchJson<ProtectedResourceMetadata>(candidate);
    if (resource) break;
  }

  const authorizationServers = (resource?.authorization_servers ?? []).filter(Boolean);
  const authorizationServer = authorizationServers[0] ?? server.origin;
  const as = new URL(authorizationServer);

  const metadataCandidates = [
    new URL(`/.well-known/oauth-authorization-server${as.pathname === "/" ? "" : as.pathname}`, as.origin).toString(),
    new URL(`/.well-known/openid-configuration${as.pathname === "/" ? "" : as.pathname}`, as.origin).toString(),
    new URL("/.well-known/openid-configuration", as.origin).toString(),
    new URL("/.well-known/oauth-authorization-server", as.origin).toString(),
  ];

  let metadata: AuthorizationServerMetadata | null = null;
  for (const candidate of metadataCandidates) {
    metadata = await fetchJson<AuthorizationServerMetadata>(candidate);
    if (metadata?.authorization_endpoint && metadata?.token_endpoint) break;
  }
  if (!metadata?.authorization_endpoint || !metadata?.token_endpoint) {
    throw new Error(
      `Could not find the OAuth authorization server for ${serverUrl}. ` +
        "The server may require a different authentication method, or its discovery documents are unavailable.",
    );
  }

  return {
    authorizationServer,
    authorizationEndpoint: metadata.authorization_endpoint,
    tokenEndpoint: metadata.token_endpoint,
    registrationEndpoint: metadata.registration_endpoint ?? null,
    resource: resource?.resource ?? serverUrl,
    scopes: resource?.scopes_supported ?? metadata.scopes_supported ?? [],
  };
}

interface RegistrationResponse {
  client_id?: string;
  client_secret?: string;
  scope?: string;
}

async function registerClient(
  metadata: OAuthDiscovery,
  redirectUri: string,
  scope: string | null,
): Promise<{ clientId: string; clientSecret: string | null }> {
  if (!metadata.registrationEndpoint) {
    throw new Error(
      "This MCP server's authorization server does not support dynamic client registration, " +
        "so Mistgram cannot register itself automatically.",
    );
  }
  const body: Record<string, unknown> = {
    client_name: "Mistgram",
    redirect_uris: [redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
  if (scope) body.scope = scope;
  const response = await fetch(metadata.registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(
      `Dynamic client registration failed (${response.status})${text ? `: ${text.slice(0, 300)}` : ""}.`,
    );
  }
  let parsed: RegistrationResponse | null = null;
  try {
    parsed = JSON.parse(text) as RegistrationResponse;
  } catch {
    parsed = null;
  }
  if (!parsed?.client_id) throw new Error("The authorization server did not return a client ID.");
  return { clientId: parsed.client_id, clientSecret: parsed.client_secret ?? null };
}

export interface OAuthStart {
  url: string;
  state: string;
}

/** Build the authorization URL the user opens in a browser. */
export async function beginOAuth(
  server: McpServerRecord,
  redirectUri: string,
  wwwAuthenticate?: string | null,
): Promise<OAuthStart> {
  if (!server.url) throw new Error("This MCP server has no URL to authorize.");
  const stored = await getOAuth(server.id);
  const metadata = await discover(server.url, wwwAuthenticate ?? null);
  const scope = stored?.scope || (metadata.scopes.length ? metadata.scopes.join(" ") : null) || null;

  let clientId = stored?.clientId ?? null;
  let clientSecret = stored?.clientSecret ?? null;
  if (!clientId) {
    const registration = await registerClient(metadata, redirectUri, scope);
    clientId = registration.clientId;
    clientSecret = registration.clientSecret;
  }

  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const state = base64url(randomBytes(24));

  const url = new URL(metadata.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("resource", metadata.resource);
  if (scope) url.searchParams.set("scope", scope);

  pending.set(state, {
    serverId: server.id,
    verifier,
    redirectUri,
    resource: metadata.resource,
    createdAt: Date.now(),
  });
  for (const [key, value] of pending) {
    if (Date.now() - value.createdAt > STATE_TTL_MS) pending.delete(key);
  }

  const record: McpOAuthRecord = {
    serverId: server.id,
    authorizationServer: metadata.authorizationServer,
    authorizationEndpoint: metadata.authorizationEndpoint,
    tokenEndpoint: metadata.tokenEndpoint,
    registrationEndpoint: metadata.registrationEndpoint,
    clientId,
    clientSecret,
    scope,
    resource: metadata.resource,
    accessToken: stored?.accessToken ?? null,
    refreshToken: stored?.refreshToken ?? null,
    tokenType: stored?.tokenType ?? null,
    expiresAt: stored?.expiresAt ?? null,
    updatedAt: Date.now(),
  };
  await saveOAuth(record);
  log.info(`authorization started for ${server.name}`);
  return { url: url.toString(), state };
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

async function exchange(tokenEndpoint: string, params: Record<string, string>): Promise<TokenResponse> {
  const response = await fetch(tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
  });
  const text = await response.text();
  let parsed: TokenResponse | null = null;
  try {
    parsed = JSON.parse(text) as TokenResponse;
  } catch {
    parsed = null;
  }
  if (!response.ok || !parsed?.access_token) {
    const detail = parsed?.error_description || parsed?.error || text.slice(0, 300);
    throw new Error(
      `The authorization server rejected the token request (${response.status})${detail ? `: ${detail}` : ""}.`,
    );
  }
  return parsed;
}

/** Exchange the authorization code, store the tokens and return the server id. */
export async function completeOAuth(code: string, state: string): Promise<{ serverId: string }> {
  const entry = pending.get(state);
  if (!entry) {
    throw new Error("This authorization link is no longer valid. Start the connection again.");
  }
  pending.delete(state);
  const record = await getOAuth(entry.serverId);
  if (!record?.clientId || !record.tokenEndpoint) {
    throw new Error("The authorization request is missing its client registration. Start again.");
  }
  const params: Record<string, string> = {
    grant_type: "authorization_code",
    code,
    redirect_uri: entry.redirectUri,
    client_id: record.clientId,
    code_verifier: entry.verifier,
    resource: entry.resource,
  };
  if (record.clientSecret) params.client_secret = record.clientSecret;
  const tokens = await exchange(record.tokenEndpoint, params);
  await saveOAuth({
    ...record,
    accessToken: tokens.access_token ?? null,
    refreshToken: tokens.refresh_token ?? record.refreshToken,
    tokenType: tokens.token_type ?? "Bearer",
    scope: tokens.scope ?? record.scope,
    expiresAt: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : null,
    updatedAt: Date.now(),
  });
  log.info(`authorization completed for ${entry.serverId}`);
  return { serverId: entry.serverId };
}

/** Refresh an expired access token. Returns true when a new token was stored. */
export async function refreshAccessToken(serverId: string): Promise<boolean> {
  const record = await getOAuth(serverId);
  if (!record?.refreshToken || !record.tokenEndpoint || !record.clientId) return false;
  try {
    const params: Record<string, string> = {
      grant_type: "refresh_token",
      refresh_token: record.refreshToken,
      client_id: record.clientId,
    };
    if (record.clientSecret) params.client_secret = record.clientSecret;
    if (record.resource) params.resource = record.resource;
    const tokens = await exchange(record.tokenEndpoint, params);
    await saveOAuth({
      ...record,
      accessToken: tokens.access_token ?? null,
      refreshToken: tokens.refresh_token ?? record.refreshToken,
      tokenType: tokens.token_type ?? record.tokenType ?? "Bearer",
      expiresAt: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : null,
      updatedAt: Date.now(),
    });
    return true;
  } catch (err) {
    log.warn(`token refresh failed for ${serverId}: ${(err as Error).message}`);
    return false;
  }
}

/** `Authorization` header for the server, refreshing the token when it is about to expire. */
export async function authHeadersFor(serverId: string): Promise<Record<string, string>> {
  const record = await getOAuth(serverId);
  if (!record?.accessToken) return {};
  if (record.expiresAt && Date.now() > record.expiresAt - 60_000) {
    await refreshAccessToken(serverId);
    const refreshed = await getOAuth(serverId);
    if (refreshed?.accessToken) {
      return { authorization: `${refreshed.tokenType ?? "Bearer"} ${refreshed.accessToken}` };
    }
  }
  return { authorization: `${record.tokenType ?? "Bearer"} ${record.accessToken}` };
}

export function hasPendingAuthorization(serverId: string): boolean {
  for (const entry of pending.values()) {
    if (entry.serverId === serverId && Date.now() - entry.createdAt <= STATE_TTL_MS) return true;
  }
  return false;
}

/** Test hook: clear in-flight authorization states. */
export function resetPendingAuthorizations(): void {
  pending.clear();
}
