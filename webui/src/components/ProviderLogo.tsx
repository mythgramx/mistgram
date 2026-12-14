import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";

export interface ProviderLogoSource {
  name: string;
  baseUrl?: string | null;
  docsUrl?: string | null;
}

const SUBDOMAIN_PREFIXES = new Set([
  "www",
  "docs",
  "api",
  "console",
  "integrate",
  "router",
  "openai",
  "api-docs",
  "inference-docs",
  "open",
  "llm",
  "ai-gateway",
  "gen",
  "platform",
  "cloud",
  "dashboard",
  "app",
  "beta",
]);

/** Resolve the public website domain for a provider. */
export function providerDomain(provider: ProviderLogoSource): string {
  const candidates = [provider.docsUrl, provider.baseUrl].filter(Boolean) as string[];
  for (const raw of candidates) {
    try {
      const host = new URL(raw).hostname.replace(/^www\./i, "");
      if (!host || host === "localhost" || host === "127.0.0.1") continue;
      if (host === "github.com" && provider.baseUrl) continue;
      const parts = host.split(".");
      while (parts.length > 2 && SUBDOMAIN_PREFIXES.has(parts[0])) parts.shift();
      const domain = parts.join(".");
      if (domain.includes(".")) return domain;
    } catch {
      // Ignore malformed provider URLs and try the next candidate.
    }
  }
  return "";
}

/** Resolve a clickable provider website, including local endpoints. */
export function providerWebsite(provider: ProviderLogoSource): string {
  const domain = providerDomain(provider);
  if (domain) return `https://${domain}`;
  try {
    const url = new URL(provider.baseUrl ?? "");
    if (url.protocol === "http:" || url.protocol === "https:") return url.origin;
  } catch {
    // No usable website.
  }
  return "";
}

function providerInitials(name: string): string {
  const words = name
    .replace(/[^a-zA-Z0-9 ]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

export function ProviderLogo({ provider, size = 30 }: { provider: ProviderLogoSource | null; size?: number }) {
  const [failed, setFailed] = useState(false);
  const domain = provider ? providerDomain(provider) : "";
  useEffect(() => setFailed(false), [domain]);
  return (
    <span className="provider-logo" style={{ width: size, height: size }} title={domain || provider?.name} aria-hidden="true">
      {domain && !failed ? (
        <img
          src={`https://www.google.com/s2/favicons?sz=128&domain=${encodeURIComponent(domain)}`}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <span>{provider ? providerInitials(provider.name) : "?"}</span>
      )}
    </span>
  );
}

export function ProviderLink({ provider, size = 30 }: { provider: ProviderLogoSource | null; size?: number }) {
  if (!provider) return <ProviderLogo provider={null} size={size} />;
  const website = providerWebsite(provider);
  if (!website) return <ProviderLogo provider={provider} size={size} />;
  return (
    <a
      className="provider-logo-link"
      href={website}
      target="_blank"
      rel="noreferrer noopener"
      title={`Open ${provider.name} website`}
      aria-label={`Open ${provider.name} website`}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <ProviderLogo provider={provider} size={size} />
      <span className="provider-logo-external" aria-hidden="true">
        <ExternalLink size={10} />
      </span>
    </a>
  );
}
