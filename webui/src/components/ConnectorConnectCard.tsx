import { Check, ExternalLink, Loader2, Plug, X } from "lucide-react";
import type { ConnectorConnectState } from "../lib/types.ts";
import { ConnectorLogo } from "./ConnectorLogo.tsx";

export function ConnectorConnectCard({ connector }: { connector: ConnectorConnectState }) {
  const pending = connector.status === "pending";
  const connected = connector.status === "connected";
  const failed = connector.status === "failed";
  const timeout = connector.status === "timeout";
  const needsAuth = connector.status === "needs_auth";
  const canConnect = (pending || timeout) && Boolean(connector.url);

  return (
    <div className={`connector-connect-card ${connector.status}`}>
      <ConnectorLogo name={connector.name || connector.slug} logo={connector.logo} appUrl={connector.appUrl} size={30} />
      <div className="connector-connect-body">
        <div className="connector-connect-title">{connector.name || connector.slug}</div>
        <div className="connector-connect-status">
          {pending && (
            <>
              <Loader2 className="spin" size={12} /> Waiting for you to authorize…
            </>
          )}
          {connected && (
            <>
              <Check size={12} /> Connected
            </>
          )}
          {failed && (
            <>
              <X size={12} /> Connection failed
            </>
          )}
          {timeout && <>Connection not completed</>}
          {needsAuth && <>Credentials required</>}
        </div>
        {connector.message && <div className="connector-connect-message">{connector.message}</div>}
      </div>
      {needsAuth && (
        <a
          className="btn primary connector-connect-btn"
          href={`/connectors?connector=${encodeURIComponent(connector.slug)}`}
        >
          <Plug size={14} /> Configure
        </a>
      )}
      {canConnect && (
        <a
          className="btn primary connector-connect-btn"
          href={connector.url ?? undefined}
          target="_blank"
          rel="noreferrer noopener"
        >
          <ExternalLink size={14} /> Connect
        </a>
      )}
      {connected && (
        <span className="connector-connect-done" aria-label="Connected">
          <Check size={15} />
        </span>
      )}
    </div>
  );
}
