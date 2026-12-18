import { useState } from "react";

function initialsOf(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0])
      .join("")
      .toUpperCase() || "AC"
  );
}

/**
 * Logo of an external ACP agent. The catalogue stores a favicon URL from the agent's own website;
 * when the image cannot load the initials keep the row readable, exactly like ProviderLogo.
 */
export function AcpLogo({
  name,
  logoUrl,
  size = 26,
}: {
  name: string;
  logoUrl?: string | null;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <span
      className="acp-logo"
      style={{ width: size, height: size, borderRadius: Math.max(4, Math.round(size * 0.25)) }}
      aria-hidden="true"
    >
      {logoUrl && !failed ? (
        <img
          src={logoUrl}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="acp-logo-initials" style={{ fontSize: Math.max(9, Math.round(size * 0.4)) }}>
          {initialsOf(name)}
        </span>
      )}
    </span>
  );
}
