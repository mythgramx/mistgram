import { useState } from "react";

/** Fallback logo from the connector's own website, used when Composio has no logo URL. */
export function connectorFavicon(appUrl: string | null | undefined): string | null {
  if (!appUrl) return null;
  try {
    const host = new URL(appUrl).hostname;
    if (!host) return null;
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`;
  } catch {
    return null;
  }
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function ConnectorLogo({
  name,
  logo,
  appUrl,
  size = 30,
}: {
  name: string;
  logo?: string | null;
  appUrl?: string | null;
  size?: number;
}) {
  const sources = [logo, connectorFavicon(appUrl)].filter((value): value is string => Boolean(value));
  const [index, setIndex] = useState(0);
  const src = sources[index];
  if (!src) {
    return (
      <span className="connector-logo fallback" style={{ width: size, height: size, fontSize: size * 0.36 }}>
        {initials(name)}
      </span>
    );
  }
  return (
    <img
      className="connector-logo"
      src={src}
      width={size}
      height={size}
      loading="lazy"
      alt=""
      onError={() => setIndex((value) => value + 1)}
    />
  );
}
