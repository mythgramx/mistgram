import { useState } from "react";
import { Terminal } from "lucide-react";
import type { McpServerKind } from "../lib/types.ts";

function faviconFor(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname;
    return host ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128` : null;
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

/** Server mark: the remote server's own favicon, a terminal glyph for local servers, initials as a last resort. */
export function McpLogo({
  name,
  kind,
  logo,
  url,
  size = 38,
}: {
  name: string;
  kind: McpServerKind;
  logo?: string | null;
  url?: string | null;
  size?: number;
}) {
  const sources = [logo, faviconFor(url)].filter((value): value is string => Boolean(value));
  const [index, setIndex] = useState(0);
  const src = kind === "remote" ? sources[index] : undefined;

  if (!src) {
    return (
      <span
        className={`mcp-logo ${kind === "local" ? "local" : "fallback"}`}
        style={{ width: size, height: size, fontSize: size * 0.34 }}
        aria-hidden="true"
      >
        {kind === "local" ? <Terminal size={size * 0.44} strokeWidth={1.8} /> : initials(name)}
      </span>
    );
  }
  return (
    <img
      className="mcp-logo"
      src={src}
      width={size}
      height={size}
      alt=""
      loading="lazy"
      onError={() => setIndex((value) => value + 1)}
    />
  );
}
