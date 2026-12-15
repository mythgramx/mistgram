import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  Check,
  ExternalLink,
  KeyRound,
  Loader2,
  Plug,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api.ts";
import type { Connector, ConnectorAuthField, ConnectorsResponse } from "../lib/types.ts";
import { ConnectorLogo } from "../components/ConnectorLogo.tsx";

const CONNECT_TIMEOUT_MS = 3 * 60 * 1000;

function authLabel(scheme: string | null): string {
  const upper = String(scheme ?? "").toUpperCase();
  if (upper === "OAUTH2") return "OAuth 2.0";
  if (upper === "OAUTH1") return "OAuth 1.0";
  if (upper === "DCR_OAUTH") return "OAuth (DCR)";
  if (upper === "CIMD_OAUTH") return "OAuth (CIMD)";
  if (upper === "S2S_OAUTH2") return "OAuth 2.0 (S2S)";
  return scheme ? scheme : "OAuth";
}

type Filter = "all" | "connected" | "available";

interface PendingConnection {
  url: string;
  startedAt: number;
  status: "pending" | "timeout";
}

export function ConnectorsPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<ConnectorsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [userIdInput, setUserIdInput] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<Record<string, PendingConnection>>({});
  const [disconnectTarget, setDisconnectTarget] = useState<string | null>(null);
  const [authRequest, setAuthRequest] = useState<{
    connector: Connector;
    authScheme: string | null;
    fields: ConnectorAuthField[];
    hintUrl: string | null;
  } | null>(null);
  const [authValues, setAuthValues] = useState<Record<string, string>>({});
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const noticeTimer = useRef<number | null>(null);

  const flash = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 6000);
  }, []);

  const beginAuth = useCallback(
    (connector: Connector, authScheme: string | null, fields: ConnectorAuthField[], hintUrl: string | null) => {
      setAuthRequest({ connector, authScheme, fields, hintUrl });
      setAuthValues(Object.fromEntries(fields.map((field) => [field.name, field.default ?? ""])));
      setAuthError(null);
    },
    [],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.connectors();
      setData(res);
      setUserIdInput(res.userId);
      if (res.error) setError(res.error);
      if (!res.configured) setSettingsOpen(true);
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

  const focusSlug = searchParams.get("connector");
  useEffect(() => {
    if (!focusSlug || !data || loading) return;
    const connector = data.connectors.find((item) => item.slug === focusSlug);
    if (!connector || connector.connected) {
      setSearchParams({}, { replace: true });
      return;
    }
    let cancelled = false;
    api
      .connectorAuth(connector.slug)
      .then((res) => {
        if (cancelled) return;
        beginAuth(connector, res.authScheme, res.fields, res.hintUrl);
      })
      .catch((err) => setError((err as Error).message))
      .finally(() => {
        if (!cancelled) setSearchParams({}, { replace: true });
      });
    return () => {
      cancelled = true;
    };
  }, [focusSlug, data, loading, beginAuth, setSearchParams]);

  useEffect(() => {
    const pending = Object.entries(connecting).filter(([, value]) => value.status === "pending");
    if (!pending.length) return;
    const timer = window.setInterval(() => {
      for (const [slug, value] of pending) {
        api
          .connectorStatus(slug)
          .then((res) => {
            if (res.connected) {
              setConnecting((prev) => {
                const next = { ...prev };
                delete next[slug];
                return next;
              });
              setData((prev) =>
                prev
                  ? {
                      ...prev,
                      connectedCount: prev.connectedCount + (prev.connectors.find((c) => c.slug === slug)?.connected ? 0 : 1),
                      connectors: prev.connectors.map((connector) =>
                        connector.slug === slug
                          ? {
                              ...connector,
                              connected: true,
                              status: res.status,
                              connectedAccountId: res.connectedAccountId,
                            }
                          : connector,
                      ),
                    }
                  : prev,
              );
              flash(`${slug} connected.`);
            } else if (Date.now() - value.startedAt > CONNECT_TIMEOUT_MS) {
              setConnecting((prev) => (prev[slug] ? { ...prev, [slug]: { ...prev[slug], status: "timeout" } } : prev));
            }
          })
          .catch(() => {});
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [connecting, flash]);

  const refresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      const res = await api.refreshConnectors();
      setData(res);
      if (res.error) setError(res.error);
      else flash(`Catalog refreshed — ${res.total} OAuth connectors.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRefreshing(false);
    }
  };

  const saveSettings = async (options: { clearKey?: boolean } = {}) => {
    if (!data?.configured && !apiKeyInput.trim() && !options.clearKey) {
      setError("Enter your Composio API key first.");
      return;
    }
    setSavingSettings(true);
    setError(null);
    try {
      const body: { apiKey?: string; userId?: string } = {};
      if (options.clearKey) body.apiKey = "";
      else if (apiKeyInput.trim()) body.apiKey = apiKeyInput.trim();
      if (userIdInput.trim() && userIdInput.trim() !== data?.userId) body.userId = userIdInput.trim();
      const res = await api.saveConnectorSettings(body);
      setData(res);
      setUserIdInput(res.userId);
      setApiKeyInput("");
      if (res.error) setError(res.error);
      else {
        setSettingsOpen(false);
        flash(options.clearKey ? "Composio API key removed." : "Composio settings saved.");
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingSettings(false);
    }
  };

  const toggleGlobalSubAgents = async (value: boolean) => {
    setError(null);
    try {
      const res = await api.saveConnectorSettings({ subAgentAccess: value });
      setData(res);
      if (res.error) setError(res.error);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const connect = async (connector: Connector) => {
    setBusySlug(connector.slug);
    setError(null);
    const tab = window.open("about:blank", "_blank");
    try {
      const res = await api.connectConnector(connector.slug);
      if (res.requiresCredentials) {
        tab?.close();
        beginAuth(connector, res.authScheme ?? null, res.fields ?? [], res.hintUrl ?? null);
        return;
      }
      if (!res.url) throw new Error(res.error ?? "Composio did not return a connection URL.");
      setConnecting((prev) => ({
        ...prev,
        [connector.slug]: { url: res.url!, startedAt: Date.now(), status: "pending" },
      }));
      if (tab) tab.location.href = res.url;
      else window.open(res.url, "_blank", "noopener,noreferrer");
      flash(`Authorize ${connector.name} in the new tab.`);
    } catch (err) {
      tab?.close();
      setError((err as Error).message);
    } finally {
      setBusySlug(null);
    }
  };

  const submitAuth = async () => {
    if (!authRequest) return;
    setAuthBusy(true);
    setAuthError(null);
    const tab = window.open("about:blank", "_blank");
    try {
      const res = await api.connectConnector(authRequest.connector.slug, authValues);
      if (res.requiresCredentials) {
        tab?.close();
        setAuthRequest((prev) =>
          prev
            ? {
                ...prev,
                authScheme: res.authScheme ?? prev.authScheme,
                fields: res.fields ?? prev.fields,
                hintUrl: res.hintUrl ?? prev.hintUrl,
              }
            : prev,
        );
        setAuthError("Fill every required field, then try again.");
        return;
      }
      if (!res.url) throw new Error(res.error ?? "Composio did not return a connection URL.");
      setConnecting((prev) => ({
        ...prev,
        [authRequest.connector.slug]: { url: res.url!, startedAt: Date.now(), status: "pending" },
      }));
      const name = authRequest.connector.name;
      setAuthRequest(null);
      if (tab) tab.location.href = res.url;
      else window.open(res.url, "_blank", "noopener,noreferrer");
      flash(`Authorize ${name} in the new tab.`);
    } catch (err) {
      tab?.close();
      setAuthError((err as Error).message);
    } finally {
      setAuthBusy(false);
    }
  };

  const disconnect = async (slug: string) => {
    setBusySlug(slug);
    setError(null);
    try {
      await api.disconnectConnector(slug);
      setDisconnectTarget(null);
      setConnecting((prev) => {
        const next = { ...prev };
        delete next[slug];
        return next;
      });
      setData((prev) =>
        prev
          ? {
              ...prev,
              connectedCount: Math.max(0, prev.connectedCount - (prev.connectors.find((c) => c.slug === slug)?.connected ? 1 : 0)),
              connectors: prev.connectors.map((connector) =>
                connector.slug === slug
                  ? { ...connector, connected: false, status: null, connectedAccountId: null }
                  : connector,
              ),
            }
          : prev,
      );
      flash(`${slug} disconnected.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusySlug(null);
    }
  };

  const toggleSubAgent = async (connector: Connector, value: boolean) => {
    setError(null);
    try {
      await api.updateConnector(connector.slug, { allowSubAgents: value });
      setData((prev) =>
        prev
          ? {
              ...prev,
              connectors: prev.connectors.map((item) =>
                item.slug === connector.slug ? { ...item, allowSubAgents: value } : item,
              ),
            }
          : prev,
      );
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const connectors = data?.connectors ?? [];
  const filtered = useMemo(() => {
    const value = query.trim().toLowerCase();
    return connectors.filter((connector) => {
      if (filter === "connected" && !connector.connected) return false;
      if (filter === "available" && connector.connected) return false;
      if (!value) return true;
      return (
        connector.name.toLowerCase().includes(value) ||
        connector.slug.toLowerCase().includes(value) ||
        connector.description.toLowerCase().includes(value) ||
        connector.categories.some((category) => category.name.toLowerCase().includes(value))
      );
    });
  }, [connectors, query, filter]);

  const hasKey = Boolean(data?.apiKeySet);

  return (
    <div className="settings-page">
      <header className="settings-topbar">
        <button className="settings-back" onClick={() => navigate(-1)} title="Back">
          <ArrowLeft size={17} />
          <span>Back</span>
        </button>
        <div className="settings-heading">
          <h1>Connectors</h1>
          <p>Connect apps through Composio so the agent can act on them.</p>
        </div>
        <button className="btn primary" onClick={() => navigate(-1)}>
          Done
        </button>
      </header>

      <main className="settings-main">
        <div className="skills-inner">
          <div className="settings-page-head">
            <div>
              <h2>Application connectors</h2>
              <p>
                {hasKey
                  ? `${connectors.length} OAuth-compatible connectors from Composio. Connect an app, then the agent can use its native tools.`
                  : "Add your Composio API key to load the connector catalog. Every OAuth-compatible connector is fetched — no limits."}
              </p>
            </div>
            <div className="skills-actions">
              {hasKey && (
                <button className="btn" onClick={refresh} disabled={refreshing || loading}>
                  {refreshing ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} />} Refresh
                </button>
              )}
              <button className="btn" onClick={() => setSettingsOpen((value) => !value)}>
                <KeyRound size={15} /> {settingsOpen ? "Close" : "API settings"}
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

          {(settingsOpen || !hasKey) && (
            <section className="settings-card connector-setup-card">
              <div className="settings-card-head">
                <div>
                  <h3>Composio API key</h3>
                  <p>
                    Create a project API key in the{" "}
                    <a href="https://platform.composio.dev/" target="_blank" rel="noreferrer">
                      Composio dashboard
                    </a>
                    . It is stored locally in <code>.mistgram/connectors/connectors.json</code> and only sent to
                    Composio.
                  </p>
                </div>
                {hasKey && <span className="connector-key-state"><Check size={13} /> Key saved</span>}
              </div>
              <div className="settings-card-body">
                <div className="settings-form-grid">
                  <div className="field">
                    <label>API key</label>
                    <input
                      type="password"
                      value={apiKeyInput}
                      onChange={(event) => setApiKeyInput(event.target.value)}
                      placeholder={data?.apiKeyPreview ? `Saved: ${data.apiKeyPreview}` : "comp_…"}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>
                  <div className="field">
                    <label>Composio user ID</label>
                    <input
                      value={userIdInput}
                      onChange={(event) => setUserIdInput(event.target.value)}
                      placeholder="mistgram"
                      spellCheck={false}
                    />
                  </div>
                </div>
                <div className="settings-form-actions connector-setup-actions">
                  {hasKey && (
                    <button className="btn danger" onClick={() => saveSettings({ clearKey: true })} disabled={savingSettings}>
                      <Trash2 size={14} /> Remove key
                    </button>
                  )}
                  <button className="btn primary" onClick={() => saveSettings()} disabled={savingSettings}>
                    {savingSettings ? <Loader2 className="spin" size={14} /> : null} Save
                  </button>
                </div>
              </div>
            </section>
          )}

          {hasKey && (
            <>
              <div className="connector-toolbar">
                <div className="search">
                  <Search size={16} />
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search connectors…"
                  />
                  {query && (
                    <button className="icon-btn" onClick={() => setQuery("")} title="Clear search">
                      <X size={14} />
                    </button>
                  )}
                </div>
                <div className="connector-filters">
                  {(["all", "connected", "available"] as Filter[]).map((value) => (
                    <button
                      key={value}
                      className={`connector-filter${filter === value ? " active" : ""}`}
                      onClick={() => setFilter(value)}
                    >
                      {value === "all" ? "All" : value === "connected" ? "Connected" : "Available"}
                    </button>
                  ))}
                </div>
                <div className="connector-counts">
                  <span>{filtered.length} shown</span>
                  <span>{data?.connectedCount ?? 0} connected</span>
                </div>
              </div>

              <label className="connector-global-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(data?.subAgentAccess)}
                  onChange={(event) => toggleGlobalSubAgents(event.target.checked)}
                />
                <span>
                  <strong>Allow sub-agents to use connected apps</strong>
                  <span>
                    When on, each connector also needs its own “Sub-agents” toggle. The connector management tools
                    are never exposed to sub-agents.
                  </span>
                </span>
              </label>

              {loading ? (
                <div className="empty">Loading connectors…</div>
              ) : filtered.length === 0 ? (
                <div className="empty">
                  {connectors.length === 0
                    ? "No OAuth-compatible connectors were returned. Check the API key and refresh."
                    : "No connectors match this search."}
                </div>
              ) : (
                <div className="connector-grid">
                  {filtered.map((connector) => {
                    const pending = connecting[connector.slug];
                    const busy = busySlug === connector.slug;
                    const confirming = disconnectTarget === connector.slug;
                    return (
                      <article className="connector-card" key={connector.slug}>
                        <div className="connector-card-head">
                          <ConnectorLogo
                            name={connector.name}
                            logo={connector.logo}
                            appUrl={connector.appUrl}
                            size={34}
                          />
                          <div className="connector-card-title">
                            <div className="connector-name">{connector.name}</div>
                            <div className="connector-slug">{connector.slug}</div>
                          </div>
                          {connector.connected && (
                            <span className="connector-badge connected">
                              <Check size={11} /> Connected
                            </span>
                          )}
                        </div>

                        <p className="connector-description">{connector.description || "No description provided."}</p>

                        <div className="connector-meta">
                          <span>{connector.toolsCount} tools</span>
                          {connector.categories.slice(0, 2).map((category) => (
                            <span key={category.id || category.name}>{category.name}</span>
                          ))}
                          <span
                            className="connector-oauth"
                            title={
                              connector.managedAuth
                                ? "Composio-managed OAuth app"
                                : "OAuth flow — your own app credentials may be required"
                            }
                          >
                            {authLabel(connector.authScheme)}
                          </span>
                        </div>

                        <div className="connector-card-foot">
                          <label
                            className="connector-subagent-toggle"
                            title={
                              !data?.subAgentAccess
                                ? "Enable “Allow sub-agents to use connected apps” first."
                                : !connector.connected
                                  ? "Connect this app first."
                                  : "Let sub-agents use this connector’s tools."
                            }
                          >
                            <input
                              type="checkbox"
                              checked={connector.allowSubAgents}
                              disabled={!data?.subAgentAccess || !connector.connected}
                              onChange={(event) => toggleSubAgent(connector, event.target.checked)}
                            />
                            <span>Sub-agents</span>
                          </label>

                          <div className="connector-card-actions">
                            {connector.connected ? (
                              confirming ? (
                                <>
                                  <button className="btn danger" onClick={() => disconnect(connector.slug)} disabled={busy}>
                                    {busy ? <Loader2 className="spin" size={13} /> : null} Confirm
                                  </button>
                                  <button className="btn" onClick={() => setDisconnectTarget(null)}>
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <button className="btn" onClick={() => setDisconnectTarget(connector.slug)}>
                                  Disconnect
                                </button>
                              )
                            ) : pending ? (
                              <>
                                <a
                                  className="btn"
                                  href={pending.url}
                                  target="_blank"
                                  rel="noreferrer noopener"
                                >
                                  <ExternalLink size={13} /> Open link
                                </a>
                                <span className="connector-pending">
                                  <Loader2 className="spin" size={13} /> {pending.status === "timeout" ? "Waiting" : "Connecting"}
                                </span>
                              </>
                            ) : (
                              <button className="btn primary" onClick={() => connect(connector)} disabled={busy}>
                                {busy ? <Loader2 className="spin" size={13} /> : <Plug size={13} />} Connect
                              </button>
                            )}
                          </div>
                        </div>

                        {pending?.status === "timeout" && (
                          <div className="connector-card-note">
                            The authorization was not detected yet. Finish it in the opened tab, or use Open link.
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {!hasKey && !loading && (
            <div className="connector-empty-setup">
              <Plug size={22} />
              <div>
                <strong>No Composio key yet</strong>
                <span>Add a key above to fetch every OAuth-compatible connector.</span>
              </div>
            </div>
          )}
        </div>

        {authRequest && (
          <div
            className="connector-auth-overlay"
            role="dialog"
            aria-modal="true"
            aria-label={`Connect ${authRequest.connector.name}`}
            onPointerDown={(event) => {
              if (event.target === event.currentTarget) setAuthRequest(null);
            }}
          >
            <div className="connector-auth-dialog">
              <div className="connector-auth-head">
                <ConnectorLogo
                  name={authRequest.connector.name}
                  logo={authRequest.connector.logo}
                  appUrl={authRequest.connector.appUrl}
                  size={36}
                />
                <div>
                  <h3>Connect {authRequest.connector.name}</h3>
                  <p>
                    This app needs your own OAuth app credentials. Composio stores them and uses them for the
                    authorization flow.
                  </p>
                </div>
                <button className="icon-btn" onClick={() => setAuthRequest(null)} title="Close" aria-label="Close">
                  <X size={16} />
                </button>
              </div>

              {authRequest.authScheme && (
                <div className="connector-auth-scheme">Auth scheme: {authLabel(authRequest.authScheme)}</div>
              )}

              <div className="connector-auth-fields">
                {authRequest.fields.map((field) => (
                  <label className="field" key={field.name}>
                    <span>
                      {field.label}
                      {field.required ? " *" : ""}
                    </span>
                    <input
                      type={field.secret ? "password" : field.type === "number" ? "number" : "text"}
                      value={authValues[field.name] ?? ""}
                      onChange={(event) =>
                        setAuthValues((prev) => ({ ...prev, [field.name]: event.target.value }))
                      }
                      placeholder={field.default ?? ""}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    {field.description && <small>{field.description}</small>}
                  </label>
                ))}
              </div>

              {authRequest.hintUrl && (
                <a className="connector-auth-hint" href={authRequest.hintUrl} target="_blank" rel="noreferrer">
                  <ExternalLink size={13} /> Where to find these credentials
                </a>
              )}

              {authError && <div className="connector-error">{authError}</div>}

              <div className="settings-form-actions">
                <button className="btn" onClick={() => setAuthRequest(null)} disabled={authBusy}>
                  Cancel
                </button>
                <button className="btn primary" onClick={submitAuth} disabled={authBusy}>
                  {authBusy ? <Loader2 className="spin" size={14} /> : <Plug size={14} />} Save & Connect
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
