import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Gamepad2,
  Globe,
  Hash,
  Loader2,
  MessageCircle,
  MessagesSquare,
  Plug,
  Plus,
  RefreshCw,
  Send,
  Settings2,
  Trash2,
  Unplug,
  X,
} from "lucide-react";
import { api } from "../lib/api.ts";
import { connectGlobal } from "../lib/ws.ts";
import { copyText } from "../lib/clipboard.ts";
import type {
  ChannelCatalogEntry,
  ChannelDraft,
  ChannelKind,
  ChannelView,
  ChannelsResponse,
} from "../lib/types.ts";
import { WorkspacePicker } from "../components/WorkspacePicker.tsx";

const KIND_ICONS: Record<ChannelKind, typeof Send> = {
  telegram: Send,
  whatsapp: MessageCircle,
  wechat: MessagesSquare,
  discord: Gamepad2,
  slack: Hash,
  webchat: Globe,
};

const KIND_LABELS: Record<ChannelKind, string> = {
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  wechat: "WeChat",
  discord: "Discord",
  slack: "Slack",
  webchat: "Webchat",
};

type Filter = "all" | "connected" | "enabled";

interface FormState {
  id: string | null;
  kind: ChannelKind;
  name: string;
  enabled: boolean;
  config: Record<string, string>;
  workspace: string;
  agent: string;
}

interface DialogState {
  mode: "create" | "edit";
  kind: ChannelKind | null;
  channel: ChannelView | null;
}

function emptyForm(kind: ChannelKind, entry: ChannelCatalogEntry, name = ""): FormState {
  const config: Record<string, string> = {};
  for (const field of entry.fields) config[field.key] = field.defaultValue ?? "";
  return {
    id: null,
    kind,
    name: name || `${entry.label} channel`,
    enabled: true,
    config,
    workspace: "",
    agent: "",
  };
}

function formFromChannel(channel: ChannelView): FormState {
  const config: Record<string, string> = {};
  for (const [key, value] of Object.entries(channel.config)) {
    config[key] = channel.secretFields.includes(key) ? "" : value === null || value === undefined ? "" : String(value);
  }
  return {
    id: channel.id,
    kind: channel.kind,
    name: channel.name,
    enabled: channel.enabled,
    config,
    workspace: channel.workspace ?? "",
    agent: channel.agent ?? "",
  };
}

function statusLabel(channel: ChannelView): string {
  if (!channel.enabled) return "Paused";
  if (channel.status === "connected") return "Connected";
  if (channel.status === "connecting") return "Connecting";
  if (channel.status === "error") return "Error";
  return "Disconnected";
}

function relative(ts: number): string {
  const delta = Date.now() - ts;
  if (delta < 60_000) return "just now";
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function ChannelsPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<ChannelsResponse | null>(null);
  const [agents, setAgents] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ChannelView | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [guide, setGuide] = useState<ChannelCatalogEntry | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const flash = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice(null), 6000);
  }, []);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await api.channels();
      setData(res);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    api
      .customAgents()
      .then((res) => setAgents(res.customAgents.map((agent) => agent.name)))
      .catch(() => {});
  }, [load]);

  useEffect(() => {
    let timer: number | null = null;
    const disconnect = connectGlobal((event) => {
      if (event.type !== "channel") return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(true), 250);
    });
    return () => {
      disconnect();
      if (timer) window.clearTimeout(timer);
    };
  }, [load]);

  useEffect(() => {
    if (!dialog && !deleteTarget && !guide) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (dialog && !saving) {
        setDialog(null);
        setForm(null);
      }
      if (deleteTarget && !deleteBusy) setDeleteTarget(null);
      if (guide) setGuide(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog, saving, deleteTarget, deleteBusy, guide]);

  const catalog = data?.catalog ?? [];
  const channels = data?.channels ?? [];
  const catalogByKind = useMemo(
    () => Object.fromEntries(catalog.map((entry) => [entry.kind, entry])) as Record<ChannelKind, ChannelCatalogEntry>,
    [catalog],
  );

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return channels.filter((channel) => {
      if (filter === "connected" && !channel.connected) return false;
      if (filter === "enabled" && !channel.enabled) return false;
      if (!term) return true;
      return (
        channel.name.toLowerCase().includes(term) ||
        KIND_LABELS[channel.kind].toLowerCase().includes(term) ||
        (channel.statusMessage ?? "").toLowerCase().includes(term)
      );
    });
  }, [channels, query, filter]);

  const openCreate = () => {
    setDialog({ mode: "create", kind: null, channel: null });
    setForm(null);
    setFormError(null);
  };

  const chooseKind = (kind: ChannelKind) => {
    const entry = catalogByKind[kind];
    setDialog({ mode: "create", kind, channel: null });
    setForm(emptyForm(kind, entry));
    setFormError(null);
  };

  const openEdit = (channel: ChannelView) => {
    setDialog({ mode: "edit", kind: channel.kind, channel });
    setForm(formFromChannel(channel));
    setFormError(null);
  };

  const save = async () => {
    if (!form) return;
    setSaving(true);
    setFormError(null);
    try {
      const body: ChannelDraft = {
        kind: form.kind,
        name: form.name.trim(),
        config: form.config,
        workspace: form.workspace.trim() || null,
        agent: form.agent.trim() || null,
        enabled: form.enabled,
      };
      if (form.id) {
        const res = await api.updateChannel(form.id, body);
        flash(`Saved ${res.channel.name}.`);
        if (res.channel.status === "error" && res.channel.statusMessage) {
          setFormError(res.channel.statusMessage);
          setSaving(false);
          return;
        }
      } else {
        const res = await api.createChannel(body);
        flash(`Created ${res.channel.name}.`);
        if (res.error) {
          setFormError(res.error);
          setSaving(false);
          await load(true);
          return;
        }
      }
      setDialog(null);
      setForm(null);
      await load(true);
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const act = async (channel: ChannelView, action: () => Promise<unknown>, message: string) => {
    setBusyId(channel.id);
    setError(null);
    try {
      await action();
      flash(message);
      await load(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await api.deleteChannel(deleteTarget.id);
      flash(`Deleted ${deleteTarget.name}.`);
      setDeleteTarget(null);
      await load(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const copy = async (value: string, label: string) => {
    if (await copyText(value)) flash(`${label} copied.`);
  };

  const webhookUrl = (channel: ChannelView) =>
    channel.webhookUrl ? `${window.location.origin}${channel.webhookUrl}` : "";
  const widgetUrl = (channel: ChannelView) =>
    channel.webchatUrl ? `${window.location.origin}${channel.webchatUrl}` : "";

  const entry = dialog?.kind ? catalogByKind[dialog.kind] : null;

  return (
    <div className="settings-page">
      <header className="settings-topbar">
        <button className="settings-back" onClick={() => navigate(-1)} title="Back">
          <ArrowLeft size={17} />
          <span>Back</span>
        </button>
        <div className="settings-heading">
          <h1>Channels</h1>
          <p>Reach the agent from a phone. Connect one channel or several; each conversation gets its own chat.</p>
        </div>
        <button className="btn primary" onClick={openCreate} disabled={!data}>
          <Plus size={15} /> Add channel
        </button>
      </header>

      <main className="settings-main">
        <div className="auto-inner">
          <div className="settings-summary">
            <div className="settings-summary-item">
              <span>Channels</span>
              <strong>{data?.counts.total ?? 0}</strong>
            </div>
            <div className="settings-summary-item">
              <span>Connected</span>
              <strong>{data?.counts.connected ?? 0}</strong>
            </div>
            <div className="settings-summary-item">
              <span>Enabled</span>
              <strong>{data?.counts.enabled ?? 0}</strong>
            </div>
          </div>

          {notice && (
            <div className="auto-notice">
              <Check size={14} />
              <span>{notice}</span>
              <button className="icon-btn" onClick={() => setNotice(null)} title="Dismiss">
                <X size={14} />
              </button>
            </div>
          )}
          {error && (
            <div className="auto-alert">
              <X size={14} />
              <span>{error}</span>
              <button className="icon-btn" onClick={() => setError(null)} title="Dismiss">
                <X size={14} />
              </button>
            </div>
          )}

          <div className="channels-toolbar">
            <div className="channels-search">
              <MessagesSquare size={15} />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search channels"
                aria-label="Search channels"
              />
            </div>
            <div className="channels-filters">
              {(["all", "connected", "enabled"] as Filter[]).map((value) => (
                <button
                  key={value}
                  className={`channels-filter${filter === value ? " active" : ""}`}
                  onClick={() => setFilter(value)}
                >
                  {value === "all" ? "All" : value === "connected" ? "Connected" : "Enabled"}
                </button>
              ))}
            </div>
            <button className="icon-btn" onClick={() => void load()} title="Refresh" aria-label="Refresh">
              <RefreshCw size={15} />
            </button>
          </div>

          {loading ? (
            <div className="channels-empty">
              <Loader2 size={18} className="spin" /> Loading channels…
            </div>
          ) : filtered.length === 0 ? (
            <div className="channels-empty">
              <Plug size={20} />
              <strong>No channels yet</strong>
              <p>Add Telegram, WhatsApp, WeChat, Discord, Slack or the built-in webchat and talk to the agent from your phone.</p>
              <button className="btn primary" onClick={openCreate}>
                <Plus size={15} /> Add channel
              </button>
            </div>
          ) : (
            <div className="channels-grid">
              {filtered.map((channel) => {
                const Icon = KIND_ICONS[channel.kind];
                const busy = busyId === channel.id;
                return (
                  <article className="channel-card" key={channel.id}>
                    <div className="channel-card-head">
                      <span className={`channel-icon ${channel.kind}`}>
                        <Icon size={18} />
                      </span>
                      <div className="channel-card-title">
                        <strong>{channel.name}</strong>
                        <span>
                          {KIND_LABELS[channel.kind]} · {catalogByKind[channel.kind]?.transport ?? ""}
                        </span>
                      </div>
                      <span className={`channel-status ${channel.status}${channel.enabled ? "" : " paused"}`}>
                        <span className="channel-dot" />
                        {statusLabel(channel)}
                      </span>
                    </div>

                    {channel.statusMessage ? (
                      <p className={`channel-message${channel.status === "error" ? " error" : ""}`}>{channel.statusMessage}</p>
                    ) : null}
                    <div className="channel-meta">
                      <span>{channel.conversations} conversation{channel.conversations === 1 ? "" : "s"}</span>
                      <span>Updated {relative(channel.updatedAt)}</span>
                      {channel.workspace && <span className="channel-workspace" title={channel.workspace}>{channel.workspace}</span>}
                    </div>

                    {channel.kind === "webchat" && channel.webchatUrl && (
                      <div className="channel-links">
                        <button className="channel-link" onClick={() => window.open(widgetUrl(channel), "_blank", "noopener")}>
                          <ExternalLink size={13} /> Open widget
                        </button>
                        <button className="channel-link" onClick={() => void copy(widgetUrl(channel), "Widget URL")}>
                          <Copy size={13} /> Copy link
                        </button>
                      </div>
                    )}
                    {(channel.kind === "whatsapp" || channel.kind === "wechat") && channel.webhookUrl && (
                      <div className="channel-links">
                        <button className="channel-link" onClick={() => void copy(webhookUrl(channel), "Webhook URL")}>
                          <Copy size={13} /> Copy webhook URL
                        </button>
                      </div>
                    )}

                    <div className="channel-actions">
                      {channel.enabled ? (
                        channel.connected ? (
                          <button
                            className="btn"
                            onClick={() => void act(channel, () => api.disconnectChannel(channel.id), `${channel.name} disconnected.`)}
                            disabled={busy}
                          >
                            {busy ? <Loader2 size={14} className="spin" /> : <Unplug size={14} />} Disconnect
                          </button>
                        ) : (
                          <button
                            className="btn"
                            onClick={() => void act(channel, () => api.connectChannel(channel.id), `${channel.name} connected.`)}
                            disabled={busy}
                          >
                            {busy ? <Loader2 size={14} className="spin" /> : <Plug size={14} />} Connect
                          </button>
                        )
                      ) : null}
                      {channel.kind !== "webchat" ? (
                        <button
                          className="btn"
                          onClick={() => void act(channel, () => api.testChannel(channel.id), "Test message sent.")}
                          disabled={busy || !channel.connected}
                          title="Send a test message to the last conversation"
                        >
                          <Send size={14} /> Test
                        </button>
                      ) : null}
                      <button className="btn" onClick={() => openEdit(channel)}>
                        <Settings2 size={14} /> Configure
                      </button>
                      <button className="btn" onClick={() => setGuide(catalogByKind[channel.kind] ?? null)}>
                        <Globe size={14} /> Guide
                      </button>
                      <button className="btn danger" onClick={() => setDeleteTarget(channel)} title="Delete channel">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          <section className="channels-help">
            <h2>How channels work</h2>
            <div className="channels-help-grid">
              <div>
                <strong>One chat per conversation</strong>
                <p>Each Telegram chat, Discord channel, Slack channel, WhatsApp number, WeChat follower or webchat browser keeps its own Mistgram session.</p>
              </div>
              <div>
                <strong>Final answer only</strong>
                <p>Reasoning and tool rows stay in the app. The channel receives the final message, generated voice clips and files the agent attached.</p>
              </div>
              <div>
                <strong>Commands</strong>
                <p><code>/new</code> <code>/stop</code> <code>/status</code> <code>/files</code> <code>/rename</code> <code>/workspace</code> <code>/archive</code> <code>/help</code></p>
              </div>
              <div>
                <strong>Files both ways</strong>
                <p>Files you send are saved to the session and read by the agent. Generated audio and attached files are uploaded back to the same channel.</p>
              </div>
            </div>
            <p className="hint">
              Full setup instructions for every platform live in the repository at <code>docs/channels.md</code>. Each card's Guide shows the same steps with links.
            </p>
          </section>
        </div>
      </main>

      {dialog && (
        <div className="confirm-overlay" onClick={() => !saving && (setDialog(null), setForm(null))}>
          <div className="confirm-dialog channel-dialog" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
            <div className="details-head">
              <div>
                <div className="confirm-title">
                  {dialog.mode === "edit" ? `Configure ${dialog.channel?.name ?? "channel"}` : "Add a channel"}
                </div>
                <div className="details-subtitle">
                  {entry ? entry.tagline : "Pick the app your users already have on their phone."}
                </div>
              </div>
              <button
                className="icon-btn"
                onClick={() => {
                  setDialog(null);
                  setForm(null);
                }}
                title="Close"
              >
                <X size={16} />
              </button>
            </div>

            {!form && dialog.mode === "create" ? (
              <div className="channel-kind-grid">
                {catalog.map((item) => {
                  const Icon = KIND_ICONS[item.kind];
                  return (
                    <button key={item.kind} className="channel-kind" onClick={() => chooseKind(item.kind)}>
                      <span className={`channel-icon ${item.kind}`}>
                        <Icon size={18} />
                      </span>
                      <strong>{item.label}</strong>
                      <span>{item.tagline}</span>
                      <small>{item.transport}</small>
                    </button>
                  );
                })}
              </div>
            ) : form && entry ? (
              <div className="channel-form">
                <label className="field">
                  <span>Channel name</span>
                  <input
                    value={form.name}
                    onChange={(event) => setForm({ ...form, name: event.target.value })}
                    placeholder={entry.label}
                  />
                </label>

                {entry.fields.map((field) => {
                  const saved = dialog.mode === "edit" && field.secret && dialog.channel?.secretFields.includes(field.key);
                  return (
                    <label className="field" key={field.key}>
                      <span>
                        {field.label}
                        {field.required && <em> *</em>}
                      </span>
                      {field.multiline ? (
                        <textarea
                          rows={3}
                          value={form.config[field.key] ?? ""}
                          placeholder={saved ? "Saved — leave blank to keep" : field.placeholder}
                          onChange={(event) =>
                            setForm({ ...form, config: { ...form.config, [field.key]: event.target.value } })
                          }
                        />
                      ) : (
                        <input
                          type={field.secret ? "password" : "text"}
                          value={form.config[field.key] ?? ""}
                          placeholder={saved ? "Saved — leave blank to keep" : field.placeholder}
                          onChange={(event) =>
                            setForm({ ...form, config: { ...form.config, [field.key]: event.target.value } })
                          }
                        />
                      )}
                      {field.help && <span className="hint">{field.help}</span>}
                    </label>
                  );
                })}

                <label className="field">
                  <span>Workspace (absolute path, optional)</span>
                  <div className="channel-workspace-row">
                    <input
                      value={form.workspace}
                      onChange={(event) => setForm({ ...form, workspace: event.target.value })}
                      placeholder="Default workspace"
                    />
                    <button className="btn" type="button" onClick={() => setPickerOpen(true)}>
                      Browse
                    </button>
                  </div>
                  <span className="hint">New sessions from this channel start in this folder.</span>
                </label>

                <label className="field">
                  <span>Agent</span>
                  <select value={form.agent} onChange={(event) => setForm({ ...form, agent: event.target.value })}>
                    <option value="">Default agent</option>
                    {agents.map((agent) => (
                      <option key={agent} value={agent}>
                        {agent}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="channel-toggle">
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
                  />
                  <span>Enabled — connect and receive messages</span>
                </label>

                {dialog.mode === "edit" && dialog.channel?.kind === "webchat" && (
                  <div className="channel-embed">
                    <span>Embed snippet</span>
                    <code>{`<iframe src="${widgetUrl(dialog.channel)}" style="width:100%;height:640px;border:0;border-radius:12px" title="Mistgram webchat"></iframe>`}</code>
                    <button
                      className="btn"
                      onClick={() =>
                        void copy(
                          `<iframe src="${widgetUrl(dialog.channel!)}" style="width:100%;height:640px;border:0;border-radius:12px" title="Mistgram webchat"></iframe>`,
                          "Embed snippet",
                        )
                      }
                    >
                      <Copy size={14} /> Copy snippet
                    </button>
                  </div>
                )}

                {dialog.mode === "edit" && dialog.channel?.webhookUrl && (
                  <div className="channel-embed">
                    <span>Webhook URL</span>
                    <code>{webhookUrl(dialog.channel)}</code>
                    <button className="btn" onClick={() => void copy(webhookUrl(dialog.channel!), "Webhook URL")}>
                      <Copy size={14} /> Copy URL
                    </button>
                  </div>
                )}

                {formError && <div className="channel-form-error">{formError}</div>}

                <div className="channel-form-actions">
                  <button className="btn" onClick={() => setGuide(entry)} type="button">
                    <Globe size={14} /> Setup guide
                  </button>
                  <span className="channel-form-spacer" />
                  <button
                    className="btn"
                    type="button"
                    onClick={() => {
                      setDialog(null);
                      setForm(null);
                    }}
                    disabled={saving}
                  >
                    Cancel
                  </button>
                  <button className="btn primary" type="button" onClick={() => void save()} disabled={saving}>
                    {saving ? <Loader2 size={14} className="spin" /> : <Check size={14} />}
                    {dialog.mode === "edit" ? "Save" : "Create channel"}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {guide && (
        <div className="confirm-overlay" onClick={() => setGuide(null)}>
          <div className="confirm-dialog channel-guide" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
            <div className="details-head">
              <div>
                <div className="confirm-title">{guide.label} setup guide</div>
                <div className="details-subtitle">{guide.tagline}</div>
              </div>
              <button className="icon-btn" onClick={() => setGuide(null)} title="Close">
                <X size={16} />
              </button>
            </div>
            <ol className="channel-guide-steps">
              {guide.guide.map((step, index) => (
                <li key={step.title}>
                  <span className="channel-guide-number">{index + 1}</span>
                  <div>
                    <strong>{step.title}</strong>
                    <p>{step.body}</p>
                    {step.link && (
                      <a href={step.link} target="_blank" rel="noreferrer noopener">
                        Official documentation <ExternalLink size={12} />
                      </a>
                    )}
                  </div>
                </li>
              ))}
            </ol>
            <div className="channel-guide-foot">
              <span className="hint">Transport: {guide.transport}</span>
              <a className="btn" href={guide.docs} target="_blank" rel="noreferrer noopener">
                <ExternalLink size={14} /> Platform docs
              </a>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="confirm-overlay" onClick={() => !deleteBusy && setDeleteTarget(null)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
            <div className="confirm-title">Delete {deleteTarget.name}?</div>
            <p className="confirm-text">
              The channel stops receiving messages. Existing Mistgram chats are kept; the conversation links for this channel are removed.
            </p>
            <div className="confirm-actions">
              <button className="btn" onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>
                Cancel
              </button>
              <button className="btn danger" onClick={() => void confirmDelete()} disabled={deleteBusy}>
                {deleteBusy ? <Loader2 size={14} className="spin" /> : <Trash2 size={14} />} Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {pickerOpen && (
        <div className="picker-overlay" onClick={() => setPickerOpen(false)}>
          <div className="picker-shell" onClick={(event) => event.stopPropagation()}>
            <WorkspacePicker
              current={form?.workspace || ""}
              onPick={(path) => {
                if (form) setForm({ ...form, workspace: path });
                setPickerOpen(false);
              }}
              onClose={() => setPickerOpen(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
