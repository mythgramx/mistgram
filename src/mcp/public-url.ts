import type { IncomingHttpHeaders } from "node:http";

let learnedPublic: string | null = null;
let learnedAny: string | null = null;

function normalize(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.replace(/\/+$/, "") : null;
}

function isLoopbackBase(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
  } catch {
    return true;
  }
}

function firstHeader(value: string | string[] | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const first = raw?.split(",")[0]?.trim();
  return first ? first : null;
}

/**
 * The origin the caller used to reach the app, honouring proxy headers. OAuth redirects must point
 * here, not at the socket the request arrived on.
 */
export function requestBaseUrl(headers: IncomingHttpHeaders, protocol = "http"): string | null {
  const host = firstHeader(headers["x-forwarded-host"]) ?? firstHeader(headers.host);
  if (!host) return null;
  const proto = firstHeader(headers["x-forwarded-proto"]) ?? protocol;
  return `${proto}://${host}`;
}

/**
 * Remembers the browser origin. Agent tools run outside any request, so the callback URL has to be
 * learned from traffic; a non-loopback origin wins over a later loopback one (health checks, local
 * curl), while a purely local install keeps using its own localhost origin.
 */
export function rememberPublicBaseUrl(value: string | null): void {
  const base = normalize(value);
  if (!base) return;
  learnedAny = base;
  if (!isLoopbackBase(base)) learnedPublic = base;
}

export function resetPublicBaseUrl(): void {
  learnedPublic = null;
  learnedAny = null;
}

export function publicBaseUrl(): string {
  const configured = normalize(process.env.MISTGRAM_PUBLIC_URL);
  if (configured) return configured;
  return learnedPublic ?? learnedAny ?? `http://127.0.0.1:${process.env.PORT ?? 1000}`;
}

export function oauthCallbackUrl(): string {
  return `${publicBaseUrl()}/api/mcp/oauth/callback`;
}
