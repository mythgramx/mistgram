import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api.ts";
import { copyText } from "../lib/clipboard.ts";
import type { AcpAgent, AcpAgentDraft, AcpAgentsResponse, AcpPreset } from "../lib/types.ts";
import { AcpLogo } from "./AcpLogo.tsx";

interface FormState {
  mode: "create" | "edit";
  id: string | null;
  name: string;
  command: string;
  args: string;
  env: string;
  cwd: string;
  website: string;
  logoUrl: string;
  description: string;
}

const EMPTY_FORM: FormState = {
  mode: "create",
  id: null,
  name: "",
  command: "",
  args: "",
  env: "",
  cwd: "",
  website: "",
  logoUrl: "",
  description: "",
};

function commandLine(value: { command: string; args: string[] }): string {
  return [value.command, ...value.args].join(" ").trim();
}

function hostOf(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function formFromAgent(agent: AcpAgent): FormState {
  return {
    mode: "edit",
    id: agent.id,
    name: agent.name,
    command: agent.command,
    args: agent.args.join("\n"),
    env: Object.entries(agent.env)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n"),
    cwd: agent.cwd ?? "",
    website: agent.website ?? "",
    logoUrl: agent.logoUrl ?? "",
    description: agent.description ?? "",
  };
}

function statusLabel(agent: AcpAgent): string {
  if (agent.connected) return "Connected";
  if (agent.status === "error") return "Error";
  return "Disconnected";
}

export function AcpAgentsSettings() {
  const [data, setData] = useState<AcpAgentsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<FormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setData(await api.acpAgents());
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const agents = data?.agents ?? [];
  const presets = data?.presets ?? [];
  const connectedCount = agents.filter((agent) => agent.connected).length;

  const filteredAgents = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return agents;
    return agents.filter(
      (agent) =>
        agent.name.toLowerCase().includes(needle) ||
        commandLine(agent).toLowerCase().includes(needle) ||
        (agent.description ?? "").toLowerCase().includes(needle),
    );
  }, [agents, query]);

  const filteredPresets = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return presets;
    return presets.filter(
      (preset) =>
        preset.name.toLowerCase().includes(needle) ||
        preset.description.toLowerCase().includes(needle) ||
        commandLine(preset).toLowerCase().includes(needle),
    );
  }, [presets, query]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const connectPreset = (preset: AcpPreset) =>
    run(`preset:${preset.id}`, async () => {
      const res = await api.connectAcpPreset(preset.id);
      await refresh();
      setNotice(
        `${preset.name} is connected${res.agent?.agentVersion ? ` · v${res.agent.agentVersion}` : ""}. ` +
          "Ask the agent in chat to use it.",
      );
    });

  const connectAgent = (agent: AcpAgent) =>
    run(`agent:${agent.id}`, async () => {
      await api.connectAcpAgent(agent.id);
      await refresh();
      setNotice(`${agent.name} is connected.`);
    });

  const disconnectAgent = (agent: AcpAgent) =>
    run(`agent:${agent.id}`, async () => {
      await api.disconnectAcpAgent(agent.id);
      await refresh();
      setNotice(`${agent.name} was disconnected.`);
    });

  const removeAgent = (agent: AcpAgent) => {
    if (!window.confirm(`Delete ${agent.name}? Its process stops and its stored sessions and runs are removed.`)) {
      return;
    }
    void run(`agent:${agent.id}`, async () => {
      await api.deleteAcpAgent(agent.id);
      await refresh();
      setNotice(`${agent.name} was deleted.`);
    });
  };

  const submitForm = (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    const draft: AcpAgentDraft = {
      name: form.name,
      command: form.command,
      args: form.args,
      env: form.env,
      cwd: form.cwd.trim() ? form.cwd.trim() : null,
      website: form.website.trim() ? form.website.trim() : null,
      logoUrl: form.logoUrl.trim() ? form.logoUrl.trim() : null,
      description: form.description.trim() ? form.description.trim() : null,
    };
    void run("form", async () => {
      try {
        const res = form.mode === "edit" && form.id ? await api.updateAcpAgent(form.id, draft) : await api.createAcpAgent(draft);
        await refresh();
        setForm(null);
        setFormError(null);
        if (res.error) {
          setError(res.error);
        } else {
          setNotice(`${draft.name} is connected.`);
        }
      } catch (err) {
        setFormError((err as Error).message);
      }
    });
  };

  const copyCommand = async (id: string, text: string) => {
    await copyText(text);
    setCopied(id);
    window.setTimeout(() => setCopied((current) => (current === id ? null : current)), 1400);
  };

  return (
    <>
      <div className="settings-page-head">
        <div>
          <h2>ACP agents</h2>
          <p>
            Connect external Agent Client Protocol agents — Claude Code, Codex, Gemini CLI and more — so the main
            agent can hand them work with its native tools.
          </p>
        </div>
        <button className="btn" onClick={() => setForm(form ? null : { ...EMPTY_FORM })}>
          {form ? "Cancel" : "Add agent"}
        </button>
      </div>

      {error && <div className="connector-error">{error}</div>}
      {notice && (
        <div className="acp-notice">
          <Check size={14} />
          <span>{notice}</span>
        </div>
      )}

      <div className="settings-summary">
        <div className="settings-summary-item">
          <span>Agents</span>
          <strong>{agents.length}</strong>
        </div>
        <div className="settings-summary-item">
          <span>Connected</span>
          <strong>{connectedCount}</strong>
        </div>
        <div className="settings-summary-item wide">
          <span>Catalogue</span>
          <strong>{presets.length} ACP agents</strong>
        </div>
      </div>

      {form && (
        <form className="settings-card acp-form" onSubmit={submitForm}>
          <div className="settings-card-head">
            <div>
              <h3>{form.mode === "edit" ? `Edit ${form.name || "agent"}` : "Add an ACP agent"}</h3>
              <p>
                The command is the executable only; every flag goes in the arguments field, one per line. Saving
                restarts the agent process.
              </p>
            </div>
          </div>
          <div className="settings-card-body">
            <div className="settings-form-grid">
              <div className="field">
                <label>Name</label>
                <input
                  value={form.name}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                  placeholder="My ACP agent"
                  required
                />
              </div>
              <div className="field">
                <label>Command</label>
                <input
                  value={form.command}
                  onChange={(event) => setForm({ ...form, command: event.target.value })}
                  placeholder="npx"
                  required
                />
              </div>
            </div>

            <div className="field">
              <label>Arguments (one per line)</label>
              <textarea
                className="acp-textarea"
                rows={3}
                value={form.args}
                onChange={(event) => setForm({ ...form, args: event.target.value })}
                placeholder={"-y\n@zed-industries/claude-code-acp"}
              />
            </div>

            <div className="field">
              <label>Environment variables (one KEY=value per line)</label>
              <textarea
                className="acp-textarea"
                rows={2}
                value={form.env}
                onChange={(event) => setForm({ ...form, env: event.target.value })}
                placeholder={"ANTHROPIC_API_KEY=sk-…\nGEMINI_API_KEY=…"}
              />
            </div>

            <div className="settings-form-grid">
              <div className="field">
                <label>Working directory (optional)</label>
                <input
                  value={form.cwd}
                  onChange={(event) => setForm({ ...form, cwd: event.target.value })}
                  placeholder="/absolute/path"
                />
              </div>
              <div className="field">
                <label>Website (optional)</label>
                <input
                  value={form.website}
                  onChange={(event) => setForm({ ...form, website: event.target.value })}
                  placeholder="https://example.com"
                />
              </div>
            </div>

            <div className="settings-form-grid">
              <div className="field">
                <label>Logo URL (optional)</label>
                <input
                  value={form.logoUrl}
                  onChange={(event) => setForm({ ...form, logoUrl: event.target.value })}
                  placeholder="https://example.com/logo.png"
                />
              </div>
              <div className="field">
                <label>Description (optional)</label>
                <input
                  value={form.description}
                  onChange={(event) => setForm({ ...form, description: event.target.value })}
                  placeholder="What this agent is good at"
                />
              </div>
            </div>

            {formError && <div className="connector-error">{formError}</div>}

            <div className="acp-form-actions">
              <button className="btn" type="submit" disabled={busy === "form"}>
                {busy === "form" ? "Connecting…" : form.mode === "edit" ? "Save and reconnect" : "Connect"}
              </button>
              <button className="btn acp-secondary" type="button" onClick={() => setForm(null)}>
                Cancel
              </button>
            </div>
          </div>
        </form>
      )}

      <div className="search">
        <Terminal size={16} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search agents and the catalogue…"
        />
        {query && (
          <button className="icon-btn" onClick={() => setQuery("")} title="Clear search">
            <X size={14} />
          </button>
        )}
      </div>

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h3>Connected agents</h3>
            <p>Each chat keeps one conversation per agent. Disconnect to stop the process; the settings are kept.</p>
          </div>
          <button className="icon-btn" onClick={() => void refresh()} title="Refresh" aria-label="Refresh agents">
            <RefreshCw size={14} />
          </button>
        </div>
        <div className="settings-card-body">
          {loading ? (
            <div className="hint">Loading…</div>
          ) : filteredAgents.length === 0 ? (
            <div className="hint">
              {agents.length === 0
                ? "No ACP agents yet. Connect one from the catalogue below, or add a custom command."
                : "No agent matches this search."}
            </div>
          ) : (
            <div className="acp-agent-list">
              {filteredAgents.map((agent) => {
                const command = commandLine(agent);
                const key = `agent:${agent.id}`;
                return (
                  <div className="acp-agent-card" key={agent.id}>
                    <AcpLogo name={agent.name} logoUrl={agent.logoUrl} size={30} />
                    <div className="acp-agent-copy">
                      <div className="acp-agent-title">
                        <span className="acp-agent-name">{agent.name}</span>
                        <span
                          className={`acp-status${agent.connected ? " ok" : agent.status === "error" ? " err" : ""}`}
                        >
                          {statusLabel(agent)}
                        </span>
                        {agent.agentVersion && <span className="acp-version">v{agent.agentVersion}</span>}
                        {agent.runningRuns > 0 && <span className="acp-version">{agent.runningRuns} running</span>}
                      </div>
                      <code className="acp-command" title={command}>
                        {command}
                      </code>
                      {agent.statusMessage && <div className="acp-agent-error">{agent.statusMessage.split("\n")[0]}</div>}
                    </div>
                    <div className="acp-agent-actions">
                      {agent.connected ? (
                        <button
                          className="btn acp-secondary"
                          onClick={() => void disconnectAgent(agent)}
                          disabled={busy === key}
                        >
                          Disconnect
                        </button>
                      ) : (
                        <button className="btn" onClick={() => void connectAgent(agent)} disabled={busy === key}>
                          {busy === key ? <Loader2 size={14} className="spin" /> : null}
                          Connect
                        </button>
                      )}
                      <button
                        className="icon-btn"
                        onClick={() => {
                          setForm(formFromAgent(agent));
                          setFormError(null);
                        }}
                        title="Edit"
                        aria-label={`Edit ${agent.name}`}
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        className="icon-btn"
                        onClick={() => removeAgent(agent)}
                        title="Delete"
                        aria-label={`Delete ${agent.name}`}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h3>Agent catalogue</h3>
            <p>
              One click saves the launch command and starts the agent. Agents own their login, model and billing —
              sign in with the CLI first when the catalogue says so.
            </p>
          </div>
          <span className="settings-nav-count">{presets.length}</span>
        </div>
        <div className="settings-card-body">
          <div className="acp-preset-grid">
            {filteredPresets.map((preset) => {
              const installed = agents.find((agent) => agent.presetId === preset.id);
              const command = commandLine(preset);
              const key = `preset:${preset.id}`;
              return (
                <div className="acp-preset-card" key={preset.id}>
                  <div className="acp-preset-head">
                    <AcpLogo name={preset.name} logoUrl={preset.logoUrl} size={26} />
                    <div className="acp-preset-copy">
                      <span className="acp-preset-name">{preset.name}</span>
                      <a
                        className="acp-preset-site"
                        href={preset.website}
                        target="_blank"
                        rel="noreferrer noopener"
                        title={preset.website}
                      >
                        {hostOf(preset.website)}
                        <ExternalLink size={11} />
                      </a>
                    </div>
                  </div>
                  <p className="acp-preset-desc">{preset.description}</p>
                  <code className="acp-command" title={command}>
                    {command}
                  </code>
                  <p className="acp-preset-req">{preset.requirement}</p>
                  <div className="acp-preset-foot">
                    <button
                      className="btn"
                      onClick={() => void connectPreset(preset)}
                      disabled={Boolean(installed?.connected) || busy === key}
                    >
                      {busy === key ? (
                        <Loader2 size={14} className="spin" />
                      ) : installed?.connected ? (
                        <Check size={14} />
                      ) : (
                        <Plus size={14} />
                      )}
                      {installed?.connected ? "Connected" : installed ? "Reconnect" : "Connect"}
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() => void copyCommand(preset.id, command)}
                      title="Copy command"
                      aria-label={`Copy the ${preset.name} command`}
                    >
                      {copied === preset.id ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h3>How the agent uses these connections</h3>
            <p>The tools are native, so the model calls them directly.</p>
          </div>
        </div>
        <div className="settings-card-body">
          <ul className="acp-facts">
            <li>
              <span>List</span>
              <strong>list_available_acp_agents</strong>
            </li>
            <li>
              <span>Delegate</span>
              <strong>call_connected_acp_agents</strong>
            </li>
            <li>
              <span>Fresh session</span>
              <strong>start_new_acp_agent_session</strong>
            </li>
            <li>
              <span>Interrupt</span>
              <strong>Interrupt_acp_agent</strong>
            </li>
            <li>
              <span>Remove</span>
              <strong>delete_acp_agents</strong>
            </li>
          </ul>
          <p className="hint">
            Live output appears in the chat side panel under ACP agents. Sub-agents can use connected MCP servers
            and apps, but never these connections: only the main agent may start another agent.
          </p>
        </div>
      </section>
    </>
  );
}
