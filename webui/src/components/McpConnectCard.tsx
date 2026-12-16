import { Blocks, Check, ExternalLink, Loader2, Settings2, X } from "lucide-react";
import type { McpConnectState } from "../lib/types.ts";
import { McpLogo } from "./McpLogo.tsx";

/** Chat card for a `connect_remote_mcp` call that is waiting on the browser. */
export function McpConnectCard({ server }: { server: McpConnectState }) {
  const pending = server.status === "pending";
  const connected = server.status === "connected";
  const failed = server.status === "failed";
  const timeout = server.status === "timeout";
  const needsAuth = server.status === "needs_auth";
  const canConnect = (pending || timeout) && Boolean(server.url);

  return (
    <div className={`mcp-connect-card ${server.status}`}>
      <McpLogo name={server.name} kind={server.kind} logo={server.logo} url={server.url} size={30} />
      <div className="mcp-connect-body">
        <div className="mcp-connect-title">
          {server.name || "MCP server"}
          <span className="mcp-connect-kind">MCP</span>
        </div>
        <div className="mcp-connect-status">
          {pending && (
            <>
              <Loader2 className="spin" size={12} /> Waiting for you to authorize…
            </>
          )}
          {connected && (
            <>
              <Check size={12} /> Connected — tools added
            </>
          )}
          {failed && (
            <>
              <X size={12} /> Connection failed
            </>
          )}
          {timeout && <>Authorization not completed</>}
          {needsAuth && <>Credentials required</>}
        </div>
        {server.message && <div className="mcp-connect-message">{server.message}</div>}
      </div>
      {canConnect && (
        <a className="btn primary mcp-connect-btn" href={server.url ?? undefined} target="_blank" rel="noreferrer noopener">
          <ExternalLink size={14} /> Authorize
        </a>
      )}
      {(failed || needsAuth || timeout) && (
        <a className="btn mcp-connect-btn" href="/mcp">
          <Settings2 size={14} /> Manage
        </a>
      )}
      {connected && (
        <span className="mcp-connect-done" aria-label="Connected">
          <Blocks size={15} />
        </span>
      )}
    </div>
  );
}
