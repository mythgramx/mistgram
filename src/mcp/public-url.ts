let override: string | null = null;

/** Set once at boot from the request host or MISTGRAM_PUBLIC_URL so OAuth callbacks resolve. */
export function setPublicBaseUrl(value: string | null): void {
  override = value ? value.replace(/\/+$/, "") : null;
}

export function publicBaseUrl(): string {
  const configured = process.env.MISTGRAM_PUBLIC_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  if (override) return override;
  return `http://127.0.0.1:${process.env.PORT ?? 1000}`;
}

export function oauthCallbackUrl(): string {
  return `${publicBaseUrl()}/api/mcp/oauth/callback`;
}
