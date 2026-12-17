import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ArrowUpRight,
  Blocks,
  Check,
  CircleAlert,
  Ellipsis,
  ExternalLink,
  Loader2,
  Pencil,
  Play,
  Plug,
  Plus,
  Power,
  RefreshCw,
  Search,
  Settings2,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api.ts";
import { connectGlobal } from "../lib/ws.ts";
import type { McpAuthType, McpResponse, McpServer, McpTool } from "../lib/types.ts";
import { McpIcon } from "../components/McpIcon.tsx";
import { McpLogo } from "../components/McpLogo.tsx";

const CONNECT_TIMEOUT_MS = 3 * 60 * 1000;

const RESOURCES: { name: string; url: string; description: string }[] = [
  {
    name: "Zapier MCP",
    url: "https://zapier.com/mcp",
    description: "Expose thousands of Zapier app actions to your agent over MCP.",
  },
  {
    name: "Awesome Remote MCP Servers",
    url: "https://github.com/punkpeye/awesome-remote-mcp-servers",
    description: "A curated list of remote MCP servers you can connect in one step.",
  },
  {
    name: "Awesome MCP Servers",
    url: "https://github.com/punkpeye/awesome-mcp-servers",
    description: "A community list of local and remote MCP servers across categories.",
  },
  {
    name: "Glama",
    url: "https://glama.ai/",
    description: "Browse, compare, and deploy MCP servers from a hosted marketplace.",
  },
  {
    name: "SafeMCP",
    url: "https://safemcp.info/",
    description: "Discover MCP servers with a focus on security and vetting.",
  },
  {
    name: "mcp.so",
    url: "https://mcp.so/",
    description: "A large directory of MCP servers, clients, and integrations.",
  },
  {
    name: "MCPServers.org",
    url: "https://mcpservers.org/",
    description: "A curated collection of the best MCP servers to start with.",
  },
];

const LOCAL_EXAMPLE = `{
  "mcpServers": {
    "files": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/you/projects"]
    }
  }
}`;

type Filter = "all" | "connected" | "remote" | "local";

interface PendingAuth {
  url: string;
  startedAt: number;
}

function faviconFor(url: string): string {
  try {
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(new URL(url).hostname)}&sz=64`;
  } catch {
    return "";
  }
}

function statusText(server: McpServer): string {
  if (!server.enabled) return "Disabled";
  switch (server.status) {
    case "connected":
      return "Connected";
    case "connecting":
      return "Connecting…";
    case "needs_auth":
      return "Needs authorization";
    case "error":
      return "Connection error";
    default:
      return "Not connected";
  }
}

function statusTone(server: McpServer): string {
  if (!server.enabled) return "off";
  if (server.status === "connected") return "ok";
  if (server.status === "needs_auth") return "warn";
  if (server.status === "error") return "bad";
  if (server.status === "connecting") return "busy";
  return "idle";
}

function kindLabel(server: McpServer): string {
  if (server.kind === "local") return "Local";
  return server.authType === "oauth" ? "Remote · OAuth" : "Remote · No auth";
}

function commandLine(server: McpServer): string {
  if (!server.command) return "";
  return [server.command, ...server.args].join(" ");
}

export function McpPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<McpResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [createKind, setCreateKind] = useState<"remote" | "local" | null>(null);
  const [editing, setEditing] = useState<McpServer | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingAuth, setPendingAuth] = useState<Record<string, PendingAuth>>({});
  const [savingSettings, setSavingSettings] = useState(false);
  const noticeTimer = useRef<number | null>(null);

  const flash = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 6000);
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await api.mcp();
      setData(res);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    return () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    };
  }, [load]);

  useEffect(() => {
    const disconnect = connectGlobal((event) => {
      if (event.type === "mcp") load();
    });
    return disconnect;
  }, [load]);

  useEffect(() => {
    if (!menuId) return;
    // Only a press outside the card menu closes it. Closing on every pointerdown removed the
    // menu before its own click fired, so a touch (or a mouse press) on an item did nothing.
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest(".mcp-card-menu-wrap")) return;
      setMenuId(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuId(null);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuId]);

  // Poll servers that are waiting on a browser authorization.
  useEffect(() => {
    const waiting = Object.entries(pendingAuth);
    if (!waiting.length) return;
    const timer = window.setInterval(() => {
      for (const [id, entry] of waiting) {
        api
          .mcpStatus(id)
          .then((status) => {
            if (status.connected) {
              setPendingAuth((prev) => {
                const next = { ...prev };
                delete next[id];
                return next;
              });
              flash("Server authorized and connected.");
              load();
              return;
            }
            if (Date.now() - entry.startedAt > CONNECT_TIMEOUT_MS) {
              setPendingAuth((prev) => {
                const next = { ...prev };
                delete next[id];
                return next;
              });
              flash("Authorization was not detected. Open the link again or retry.");
              load();
            }
          })
          .catch(() => {});
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [pendingAuth, flash, load]);

  const servers = data?.servers ?? [];
  const counts = data?.counts;

  const filtered = useMemo(() => {
    const value = query.trim().toLowerCase();
    return servers.filter((server) => {
      if (filter === "connected" && server.status !== "connected") return false;
      if (filter === "remote" && server.kind !== "remote") return false;
      if (filter === "local" && server.kind !== "local") return false;
      if (!value) return true;
      return (
        server.name.toLowerCase().includes(value) ||
        server.description.toLowerCase().includes(value) ||
        (server.url ?? "").toLowerCase().includes(value) ||
        (server.command ?? "").toLowerCase().includes(value) ||
        server.tools.some((tool) => tool.name.toLowerCase().includes(value))
      );
    });
  }, [servers, query, filter]);

  const detail = detailId ? servers.find((server) => server.id === detailId) ?? null : null;
  const dialogOpen = Boolean(createKind || editing || detail);

  useEffect(() => {
    if (!dialogOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setCreateKind(null);
      setEditing(null);
      setDetailId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialogOpen]);

  const connect = async (server: McpServer) => {
    setBusyId(server.id);
    setError(null);
    const tab = window.open("about:blank", "_blank");
    try {
      const res = await api.connectMcpServer(server.id);
      if (res.needsAuth && res.authUrl) {
        setPendingAuth((prev) => ({ ...prev, [server.id]: { url: res.authUrl!, startedAt: Date.now() } }));
        if (tab) tab.location.href = res.authUrl;
        else window.open(res.authUrl, "_blank", "noopener,noreferrer");
        flash("Authorize the server in the browser tab that just opened.");
        return;
      }
      tab?.close();
      if (res.connected) {
        flash(`${server.name} connected.`);
        setDetailId(null);
        await load();
      } else {
        setError(res.error ?? `Could not connect to ${server.name}.`);
        await load();
      }
    } catch (err) {
      tab?.close();
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const disconnect = async (server: McpServer) => {
    setBusyId(server.id);
    setError(null);
    try {
      await api.disconnectMcpServer(server.id);
      setPendingAuth((prev) => {
        const next = { ...prev };
        delete next[server.id];
        return next;
      });
      flash(`${server.name} disconnected.`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const refreshTools = async (server: McpServer) => {
    setBusyId(server.id);
    setError(null);
    try {
      await api.refreshMcpServer(server.id);
      flash(`Tool list refreshed for ${server.name}.`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (server: McpServer) => {
    setBusyId(server.id);
    setError(null);
    try {
      await api.deleteMcpServer(server.id);
      setDetailId(null);
      setMenuId(null);
      flash(`${server.name} removed.`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const patchServer = async (server: McpServer, patch: { enabled?: boolean; allowSubAgents?: boolean }) => {
    try {
      await api.updateMcpServer(server.id, patch);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const toggleSubAgentAccess = async (value: boolean) => {
    setSavingSettings(true);
    try {
      await api.saveMcpSettings({ subAgentAccess: value });
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <div className="settings-page">
      <header className="settings-topbar">
        <button className="settings-back" onClick={() => navigate(-1)} title="Back">
          <ArrowLeft size={17} />
          <span>Back</span>
        </button>
        <div className="settings-heading">
          <h1>MCP</h1>
          <p>Connect Model Context Protocol servers so the agent can use their tools.</p>
        </div>
        <button className="btn primary" onClick={() => navigate(-1)}>
          Done
        </button>
      </header>

      <main className="settings-main">
        <div className="mcp-inner">
          <div className="settings-page-head mcp-head">
            <div>
              <h2>MCP servers</h2>
              <p>
                {counts
                  ? `${counts.total} servers · ${counts.connected} connected · ${counts.tools} tools, ${counts.enabledTools} enabled`
                  : "Remote servers connect over HTTP, local servers run as a process on this machine."}
              </p>
            </div>
            <div className="mcp-head-actions">
              <button className="btn" onClick={() => setCreateKind("local")}>
                <Terminal size={15} /> Local server
              </button>
              <button className="btn primary" onClick={() => setCreateKind("remote")}>
                <Plus size={15} /> Add server
              </button>
            </div>
          </div>

          {notice && (
            <div className="skill-notice">
              <span>{notice}</span>
              <button className="skill-notice-close" onClick={() => setNotice(null)} title="Dismiss">
                <X size={14} />
              </button>
            </div>
          )}
          {error && <div className="connector-error">{error}</div>}

          <section className="mcp-resources" aria-label="Where to find MCP servers">
            <div className="mcp-resources-track">
              {RESOURCES.map((resource) => (
                <a
                  key={resource.url}
                  className="mcp-resource"
                  href={resource.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  title={`Open ${resource.name}`}
                >
                  <img
                    className="mcp-resource-logo"
                    src={faviconFor(resource.url) || undefined}
                    alt=""
                    width={28}
                    height={28}
                    loading="lazy"
                  />
                  <span className="mcp-resource-body">
                    <span className="mcp-resource-name">{resource.name}</span>
                    <span className="mcp-resource-desc">{resource.description}</span>
                  </span>
                  <span className="mcp-resource-go">
                    Go <ArrowUpRight size={12} />
                  </span>
                </a>
              ))}
            </div>
          </section>

          <div className="mcp-toolbar">
            <div className="search">
              <Search size={16} />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search servers and tools…"
                aria-label="Search MCP servers"
              />
              {query && (
                <button className="icon-btn" onClick={() => setQuery("")} title="Clear search">
                  <X size={14} />
                </button>
              )}
            </div>
            <div className="connector-filters">
              {(["all", "connected", "remote", "local"] as Filter[]).map((value) => (
                <button
                  key={value}
                  className={`connector-filter${filter === value ? " active" : ""}`}
                  onClick={() => setFilter(value)}
                >
                  {value === "all" ? "All" : value === "connected" ? "Connected" : value === "remote" ? "Remote" : "Local"}
                </button>
              ))}
            </div>
            <label className="mcp-subagent-switch" title="Allow sub-agents to use connected MCP servers">
              <input
                type="checkbox"
                checked={Boolean(data?.settings.subAgentAccess)}
                disabled={savingSettings || !data}
                onChange={(event) => toggleSubAgentAccess(event.target.checked)}
              />
              <span>Sub-agents</span>
            </label>
          </div>

          {loading ? (
            <div className="empty">Loading MCP servers…</div>
          ) : filtered.length === 0 ? (
            <div className="mcp-empty">
              <span className="mcp-empty-icon">
                <McpIcon size={26} />
              </span>
              <div>
                <strong>{servers.length ? "No servers match this search" : "No MCP servers yet"}</strong>
                <p>
                  {servers.length
                    ? "Try a different search or filter."
                    : "Add a remote server by URL, or paste the JSON for a local server that runs on this machine."}
                </p>
              </div>
              {!servers.length && (
                <button className="btn primary" onClick={() => setCreateKind("remote")}>
                  <Plus size={15} /> Add server
                </button>
              )}
            </div>
          ) : (
            <div className="mcp-grid">
              {filtered.map((server) => {
                const pending = pendingAuth[server.id];
                const busy = busyId === server.id;
                const open = menuId === server.id;
                return (
                  <article
                    key={server.id}
                    className={`mcp-card${server.enabled ? "" : " disabled"}`}
                    onClick={() => setDetailId(server.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setDetailId(server.id);
                      }
                    }}
                    role="button"
                    tabIndex={0}
                    aria-label={`${server.name}, ${statusText(server)}`}
                  >
                    <div className="mcp-card-head">
                      <McpLogo name={server.name} kind={server.kind} logo={server.logoUrl} url={server.url} size={38} />
                      <div className="mcp-card-title">
                        <span className="mcp-card-name">{server.name}</span>
                        <span className="mcp-card-kind">{kindLabel(server)}</span>
                      </div>
                      <div className="mcp-card-menu-wrap" onClick={(event) => event.stopPropagation()}>
                        <button
                          className="mcp-icon-btn"
                          aria-label={`${server.name} options`}
                          aria-haspopup="menu"
                          aria-expanded={open}
                          onClick={(event) => {
                            event.stopPropagation();
                            setMenuId(open ? null : server.id);
                          }}
                        >
                          <Ellipsis size={16} />
                        </button>
                        {open && (
                          <div className="mcp-menu" role="menu" onClick={() => setMenuId(null)}>
                            <button role="menuitem" onClick={() => setDetailId(server.id)}>
                              <Settings2 size={14} /> Manage
                            </button>
                            <button role="menuitem" onClick={() => setEditing(server)}>
                              <Pencil size={14} /> Edit
                            </button>
                            <button role="menuitem" onClick={() => refreshTools(server)} disabled={busy}>
                              <RefreshCw size={14} /> Refresh tools
                            </button>
                            {server.status === "connected" ? (
                              <button role="menuitem" onClick={() => disconnect(server)} disabled={busy}>
                                <Power size={14} /> Disconnect
                              </button>
                            ) : (
                              <button role="menuitem" onClick={() => connect(server)} disabled={busy}>
                                <Play size={14} /> Connect
                              </button>
                            )}
                            <button
                              role="menuitem"
                              onClick={() => patchServer(server, { enabled: !server.enabled })}
                            >
                              <Blocks size={14} /> {server.enabled ? "Disable for agent" : "Enable for agent"}
                            </button>
                            <button
                              role="menuitem"
                              className="danger"
                              onClick={() => {
                                setMenuId(null);
                                setDetailId(server.id);
                              }}
                            >
                              <Trash2 size={14} /> Delete
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    <p className="mcp-card-desc">{server.description || "No description."}</p>

                    <div className="mcp-card-status">
                      <span className={`mcp-status ${statusTone(server)}`}>
                        <span className="mcp-status-dot" aria-hidden="true" />
                        {statusText(server)}
                      </span>
                      {server.status === "connected" && (
                        <span className="mcp-card-count">
                          {server.enabledToolCount}/{server.tools.length} tools
                        </span>
                      )}
                    </div>

                    {server.status === "error" && server.statusMessage && (
                      <p className="mcp-card-error" title={server.statusMessage}>
                        <CircleAlert size={13} /> {server.statusMessage}
                      </p>
                    )}

                    <div className="mcp-card-foot" onClick={(event) => event.stopPropagation()}>
                      <button className="btn mcp-card-manage" onClick={() => setDetailId(server.id)}>
                        <Settings2 size={13} /> Manage
                      </button>
                      {pending ? (
                        <a className="btn primary" href={pending.url} target="_blank" rel="noreferrer noopener">
                          <ExternalLink size={13} /> Open link
                        </a>
                      ) : server.status === "connected" ? (
                        <button className="btn" onClick={() => disconnect(server)} disabled={busy}>
                          {busy ? <Loader2 className="spin" size={13} /> : null} Disconnect
                        </button>
                      ) : (
                        <button className="btn primary" onClick={() => connect(server)} disabled={busy}>
                          {busy ? <Loader2 className="spin" size={13} /> : <Plug size={13} />}
                          {server.status === "needs_auth" ? "Authorize" : "Connect"}
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </main>

      {createKind && (
        <ServerDialog
          mode="create"
          kind={createKind}
          onKindChange={setCreateKind}
          onClose={() => setCreateKind(null)}
          onSaved={async (server, result) => {
            setCreateKind(null);
            if (result?.needsAuth && result.authUrl && server) {
              setPendingAuth((prev) => ({ ...prev, [server.id]: { url: result.authUrl!, startedAt: Date.now() } }));
              window.open(result.authUrl, "_blank", "noopener,noreferrer");
              flash("Authorize the server in the browser tab that just opened.");
            } else if (result?.connected) {
              flash(`${server?.name ?? "Server"} connected.`);
            } else if (result?.error) {
              setError(result.error);
            }
            await load();
          }}
        />
      )}

      {editing && (
        <ServerDialog
          mode="edit"
          kind={editing.kind}
          server={editing}
          onKindChange={() => {}}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            flash("Server updated.");
            await load();
          }}
        />
      )}

      {detail && (
        <ServerDetail
          server={detail}
          busy={busyId === detail.id}
          pendingAuth={pendingAuth[detail.id]}
          globalSubAgents={Boolean(data?.settings.subAgentAccess)}
          onClose={() => setDetailId(null)}
          onConnect={() => connect(detail)}
          onDisconnect={() => disconnect(detail)}
          onRefresh={() => refreshTools(detail)}
          onEdit={() => {
            setDetailId(null);
            setEditing(detail);
          }}
          onReload={load}
          onDelete={() => remove(detail)}
          onPatch={(patch) => patchServer(detail, patch)}
          onToolChange={async (tool: McpTool, enabled: boolean) => {
            setData((prev) =>
              prev
                ? {
                    ...prev,
                    servers: prev.servers.map((item) =>
                      item.id !== detail.id
                        ? item
                        : {
                            ...item,
                            enabledToolCount: item.enabledToolCount + (enabled ? 1 : -1),
                            tools: item.tools.map((entry) =>
                              entry.name === tool.name ? { ...entry, enabled } : entry,
                            ),
                          },
                    ),
                  }
                : prev,
            );
            try {
              await api.setMcpToolEnabled(detail.id, tool.name, enabled);
            } catch (err) {
              setError((err as Error).message);
              await load();
            }
          }}
          onAllTools={async (enabled: boolean) => {
            try {
              await Promise.all(
                detail.tools
                  .filter((tool) => tool.enabled !== enabled)
                  .map((tool) => api.setMcpToolEnabled(detail.id, tool.name, enabled)),
              );
              await load();
            } catch (err) {
              setError((err as Error).message);
            }
          }}
        />
      )}
    </div>
  );
}

// ---- create / edit dialog -------------------------------------------------

function ServerDialog({
  mode,
  kind,
  server,
  onKindChange,
  onClose,
  onSaved,
}: {
  mode: "create" | "edit";
  kind: "remote" | "local";
  server?: McpServer;
  onKindChange: (kind: "remote" | "local") => void;
  onClose: () => void;
  onSaved: (server: McpServer | null, result?: { connected: boolean; needsAuth: boolean; authUrl: string | null; error: string | null }) => void;
}) {
  const [name, setName] = useState(server?.name ?? "");
  const [description, setDescription] = useState(server?.description ?? "");
  const [url, setUrl] = useState(server?.url ?? "");
  const [authType, setAuthType] = useState<McpAuthType>(server?.authType ?? "oauth");
  const [config, setConfig] = useState(server?.configJson ?? "");
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const firstField = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    firstField.current?.focus();
  }, []);

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (!name.trim()) next.name = "Enter a name.";
    if (!description.trim()) next.description = "Describe what this server is for.";
    if (kind === "remote") {
      if (!url.trim()) next.url = "Enter the server URL.";
      else if (!/^https?:\/\//i.test(url.trim())) next.url = "The URL must start with http:// or https://.";
    } else if (!config.trim()) {
      next.config = "Paste the server configuration JSON.";
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async () => {
    if (!validate()) return;
    setSaving(true);
    setFailure(null);
    try {
      if (mode === "edit" && server) {
        await api.updateMcpServer(server.id, {
          name: name.trim(),
          description: description.trim(),
          ...(kind === "remote" ? { url: url.trim(), authType } : { mcpConfig: config }),
        });
        onSaved(server);
        return;
      }
      const result = await api.createMcpServer({
        kind,
        name: name.trim(),
        description: description.trim(),
        ...(kind === "remote" ? { url: url.trim(), authType } : { mcpConfig: config }),
      });
      onSaved(result.server, {
        connected: result.connected,
        needsAuth: result.needsAuth,
        authUrl: result.authUrl,
        error: result.error,
      });
    } catch (err) {
      setFailure((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="mcp-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mcp-dialog-title"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="mcp-dialog">
        <div className="mcp-dialog-head">
          <div>
            <h2 id="mcp-dialog-title">{mode === "create" ? "Add an MCP server" : "Edit MCP server"}</h2>
            <p>
              {kind === "remote"
                ? "Connect a hosted server over HTTP. OAuth servers are registered automatically."
                : "Run a local server process and talk to it over stdio."}
            </p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close" title="Close">
            <X size={16} />
          </button>
        </div>

        <div className="mcp-dialog-body">
          {mode === "create" && (
            <div className="mcp-segmented" role="group" aria-label="Server type">
              <button
                className={kind === "remote" ? "active" : ""}
                onClick={() => onKindChange("remote")}
                aria-pressed={kind === "remote"}
              >
                Remote server
              </button>
              <button
                className={kind === "local" ? "active" : ""}
                onClick={() => onKindChange("local")}
                aria-pressed={kind === "local"}
              >
                Local server
              </button>
            </div>
          )}

          <div className="mcp-field-row">
            <label className="field" htmlFor="mcp-name">
              <span>Name</span>
              <input
                id="mcp-name"
                ref={firstField}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="GitHub"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={Boolean(errors.name)}
              />
              {errors.name ? <small className="mcp-field-error">{errors.name}</small> : null}
            </label>
            <label className="field" htmlFor="mcp-description">
              <span>Description</span>
              <input
                id="mcp-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="Issues, pull requests and code search"
                autoComplete="off"
                aria-invalid={Boolean(errors.description)}
              />
              {errors.description ? (
                <small className="mcp-field-error">{errors.description}</small>
              ) : (
                <small>Shown to you and the agent. It is not sent to the server.</small>
              )}
            </label>
          </div>

          {kind === "remote" ? (
            <>
              <label className="field" htmlFor="mcp-url">
                <span>Server URL</span>
                <input
                  id="mcp-url"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  placeholder="https://mcp.example.com/mcp"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={Boolean(errors.url)}
                />
                {errors.url ? <small className="mcp-field-error">{errors.url}</small> : null}
              </label>

              <fieldset className="mcp-auth">
                <legend>Authentication</legend>
                <label className={`mcp-auth-option${authType === "oauth" ? " active" : ""}`}>
                  <input
                    type="radio"
                    name="mcp-auth"
                    value="oauth"
                    checked={authType === "oauth"}
                    onChange={() => setAuthType("oauth")}
                  />
                  <span>
                    <strong>OAuth</strong>
                    <em>Recommended. Opens the server's sign-in page in your browser.</em>
                  </span>
                </label>
                <label className={`mcp-auth-option${authType === "no_auth" ? " active" : ""}`}>
                  <input
                    type="radio"
                    name="mcp-auth"
                    value="no_auth"
                    checked={authType === "no_auth"}
                    onChange={() => setAuthType("no_auth")}
                  />
                  <span>
                    <strong>No authentication</strong>
                    <em>For public servers that do not require a token.</em>
                  </span>
                </label>
              </fieldset>
            </>
          ) : (
            <div className="field">
              <label htmlFor="mcp-config">Configuration JSON</label>
              <textarea
                id="mcp-config"
                className="mcp-config-input"
                value={config}
                onChange={(event) => setConfig(event.target.value)}
                placeholder={LOCAL_EXAMPLE}
                rows={10}
                spellCheck={false}
                aria-invalid={Boolean(errors.config)}
              />
              {errors.config ? (
                <small className="mcp-field-error">{errors.config}</small>
              ) : (
                <small>
                  Paste one entry from <code>mcpServers</code>, or a bare <code>{"{ \"command\": … }"}</code> object.
                </small>
              )}
              <button className="mcp-text-btn" type="button" onClick={() => setConfig(LOCAL_EXAMPLE)}>
                Insert example
              </button>
            </div>
          )}

          {failure && <div className="connector-error">{failure}</div>}
        </div>

        <div className="mcp-dialog-foot">
          <button className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="btn primary" onClick={submit} disabled={saving}>
            {saving ? <Loader2 className="spin" size={14} /> : null}
            {mode === "create" ? "Add server" : "Save changes"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---- detail dialog -------------------------------------------------------

function ServerDetail({
  server,
  busy,
  pendingAuth,
  globalSubAgents,
  onClose,
  onConnect,
  onDisconnect,
  onRefresh,
  onEdit,
  onDelete,
  onPatch,
  onReload,
  onToolChange,
  onAllTools,
}: {
  server: McpServer;
  busy: boolean;
  pendingAuth?: PendingAuth;
  globalSubAgents: boolean;
  onClose: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onRefresh: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onPatch: (patch: { enabled?: boolean; allowSubAgents?: boolean }) => void;
  onReload: () => Promise<void>;
  onToolChange: (tool: McpTool, enabled: boolean) => void;
  onAllTools: (enabled: boolean) => void;
}) {
  const [toolQuery, setToolQuery] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [name, setName] = useState(server.name);
  const [description, setDescription] = useState(server.description);
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    setName(server.name);
    setDescription(server.description);
  }, [server.name, server.description]);

  const tools = useMemo(() => {
    const value = toolQuery.trim().toLowerCase();
    if (!value) return server.tools;
    return server.tools.filter(
      (tool) =>
        tool.name.toLowerCase().includes(value) || tool.description.toLowerCase().includes(value),
    );
  }, [server.tools, toolQuery]);

  return (
    <div
      className="mcp-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mcp-detail-title"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="mcp-dialog mcp-detail">
        <div className="mcp-dialog-head">
          <McpLogo name={server.name} kind={server.kind} logo={server.logoUrl} url={server.url} size={40} />
          <div className="mcp-detail-heading">
            <h2 id="mcp-detail-title">{server.name}</h2>
            <p>
              {kindLabel(server)}
              {server.serverVersion ? ` · v${server.serverVersion}` : ""}
              {server.protocolVersion ? ` · MCP ${server.protocolVersion}` : ""}
            </p>
          </div>
          <span className={`mcp-status ${statusTone(server)}`}>
            <span className="mcp-status-dot" aria-hidden="true" />
            {statusText(server)}
          </span>
          <button className="icon-btn" onClick={onClose} aria-label="Close" title="Close">
            <X size={16} />
          </button>
        </div>

        <div className="mcp-dialog-body">
          {server.description && <p className="mcp-detail-desc">{server.description}</p>}

          {server.status === "error" && server.statusMessage && (
            <div className="mcp-alert">
              <CircleAlert size={15} />
              <div>
                <strong>Connection failed</strong>
                <p>{server.statusMessage}</p>
              </div>
            </div>
          )}

          {pendingAuth && (
            <div className="mcp-alert info">
              <Loader2 className="spin" size={15} />
              <div>
                <strong>Waiting for authorization</strong>
                <p>
                  Finish the sign-in in your browser.{" "}
                  <a href={pendingAuth.url} target="_blank" rel="noreferrer noopener">
                    Reopen the link
                  </a>
                  .
                </p>
              </div>
            </div>
          )}

          <section className="mcp-section">
            <div className="mcp-section-head">
              <h3>Connection</h3>
              <div className="mcp-section-actions">
                <button className="btn" onClick={onRefresh} disabled={busy || server.status !== "connected"}>
                  <RefreshCw size={13} /> Refresh tools
                </button>
                {server.status === "connected" ? (
                  <button className="btn" onClick={onDisconnect} disabled={busy}>
                    Disconnect
                  </button>
                ) : (
                  <button className="btn primary" onClick={onConnect} disabled={busy}>
                    {busy ? <Loader2 className="spin" size={13} /> : <Plug size={13} />}
                    {server.status === "needs_auth" ? "Authorize" : "Connect"}
                  </button>
                )}
              </div>
            </div>
            <dl className="mcp-meta">
              {server.kind === "remote" ? (
                <>
                  <div>
                    <dt>Endpoint</dt>
                    <dd>
                      <code>{server.url}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Authentication</dt>
                    <dd>{server.authType === "oauth" ? "OAuth 2.1 + PKCE" : "None"}</dd>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <dt>Command</dt>
                    <dd>
                      <code>{commandLine(server)}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Environment</dt>
                    <dd>
                      {Object.keys(server.env).length
                        ? Object.keys(server.env).join(", ")
                        : "Inherits the app environment"}
                    </dd>
                  </div>
                </>
              )}
              <div>
                <dt>Server</dt>
                <dd>{server.serverName ? `${server.serverName}${server.serverVersion ? ` ${server.serverVersion}` : ""}` : "Not reported yet"}</dd>
              </div>
              <div>
                <dt>Tools</dt>
                <dd>
                  {server.tools.length} discovered · {server.enabledToolCount} enabled
                </dd>
              </div>
            </dl>
          </section>

          <section className="mcp-section">
            <div className="mcp-section-head">
              <h3>
                Tools <span className="mcp-count">{server.tools.length}</span>
              </h3>
              <div className="mcp-section-actions">
                <button className="btn" onClick={() => onAllTools(true)} disabled={!server.tools.length}>
                  Enable all
                </button>
                <button className="btn" onClick={() => onAllTools(false)} disabled={!server.tools.length}>
                  Disable all
                </button>
              </div>
            </div>

            {server.tools.length > 6 && (
              <div className="search mcp-tool-search">
                <Search size={15} />
                <input
                  value={toolQuery}
                  onChange={(event) => setToolQuery(event.target.value)}
                  placeholder="Filter tools…"
                  aria-label="Filter tools"
                />
              </div>
            )}

            {server.tools.length === 0 ? (
              <p className="mcp-muted">
                {server.status === "connected"
                  ? "This server did not publish any tools."
                  : "Connect the server to load its tools."}
              </p>
            ) : (
              <ul className="mcp-tool-list">
                {tools.map((tool) => (
                  <li key={tool.name} className={tool.enabled ? "" : "off"}>
                    <label className="mcp-tool-toggle">
                      <input
                        type="checkbox"
                        checked={tool.enabled}
                        onChange={(event) => onToolChange(tool, event.target.checked)}
                        aria-label={`Enable ${tool.name}`}
                      />
                      <span className="mcp-tool-body">
                        <span className="mcp-tool-name">{tool.name}</span>
                        {tool.description && <span className="mcp-tool-desc">{tool.description}</span>}
                      </span>
                    </label>
                  </li>
                ))}
                {tools.length === 0 && <li className="mcp-muted">No tools match this filter.</li>}
              </ul>
            )}
          </section>

          <section className="mcp-section">
            <div className="mcp-section-head">
              <h3>Settings</h3>
              <div className="mcp-section-actions">
                <button className="btn" onClick={() => setSettingsOpen((value) => !value)}>
                  {settingsOpen ? "Hide" : "Edit details"}
                </button>
              </div>
            </div>

            <div className="mcp-toggles">
              <label className="mcp-toggle">
                <input
                  type="checkbox"
                  checked={server.enabled}
                  onChange={(event) => onPatch({ enabled: event.target.checked })}
                />
                <span>
                  <strong>Available to the agent</strong>
                  <span>Turning this off hides every tool from this server.</span>
                </span>
              </label>
              <label className="mcp-toggle">
                <input
                  type="checkbox"
                  checked={server.allowSubAgents}
                  disabled={!globalSubAgents || server.status !== "connected"}
                  onChange={(event) => onPatch({ allowSubAgents: event.target.checked })}
                />
                <span>
                  <strong>Allow sub-agents</strong>
                  <span>
                    {globalSubAgents
                      ? "Sub-agents get this server's tools. The MCP management tools stay restricted."
                      : "Turn on sub-agent access in Settings → MCP first."}
                  </span>
                </span>
              </label>
            </div>

            {settingsOpen && (
              <div className="mcp-settings-form">
                <label className="field" htmlFor="mcp-detail-name">
                  <span>Name</span>
                  <input id="mcp-detail-name" value={name} onChange={(event) => setName(event.target.value)} />
                </label>
                <label className="field" htmlFor="mcp-detail-description">
                  <span>Description</span>
                  <input
                    id="mcp-detail-description"
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                  />
                </label>
                <div className="mcp-settings-actions">
                  <button className="btn" onClick={onEdit}>
                    <Pencil size={13} /> Edit connection
                  </button>
                  <button
                    className="btn primary"
                    disabled={savingSettings || !name.trim() || !description.trim()}
                    onClick={async () => {
                      setSavingSettings(true);
                      try {
                        await api.updateMcpServer(server.id, { name: name.trim(), description: description.trim() });
                        setSettingsOpen(false);
                        await onReload();
                      } finally {
                        setSavingSettings(false);
                      }
                    }}
                  >
                    {savingSettings ? <Loader2 className="spin" size={13} /> : null} Save details
                  </button>
                </div>
              </div>
            )}
          </section>

          <section className="mcp-section mcp-danger">
            <div className="mcp-section-head">
              <h3>Delete server</h3>
            </div>
            {confirmDelete ? (
              <div className="mcp-confirm">
                <p>Remove {server.name}? Its tools are removed from the agent and stored settings are deleted.</p>
                <div className="mcp-section-actions">
                  <button className="btn" onClick={() => setConfirmDelete(false)}>
                    Cancel
                  </button>
                  <button className="btn danger" onClick={onDelete} disabled={busy}>
                    {busy ? <Loader2 className="spin" size={13} /> : <Trash2 size={13} />} Delete server
                  </button>
                </div>
              </div>
            ) : (
              <button className="btn danger" onClick={() => setConfirmDelete(true)}>
                <Trash2 size={13} /> Delete server
              </button>
            )}
          </section>
        </div>

        <div className="mcp-dialog-foot">
          <span className="mcp-dialog-hint">
            {server.status === "connected" ? (
              <>
                <Check size={13} /> Tools are available in new messages
              </>
            ) : (
              "Connect to expose this server's tools to the agent"
            )}
          </span>
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
