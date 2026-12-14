import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Bot, Check, MessageSquare, Pencil, Plus, Search, Trash2, Upload, Wrench, X } from "lucide-react";
import { api } from "../lib/api.ts";
import type { CustomAgent, CustomAgentToolInfo, CustomAgentsResponse } from "../lib/types.ts";

const NAME_PATTERN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;

interface EditorState {
  mode: "create" | "edit";
  originalName?: string;
  name: string;
  description: string;
  systemPrompt: string;
  tools: string[];
  loading?: boolean;
}

export function CustomAgentsPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<CustomAgentsResponse | null>(null);
  const [tools, setTools] = useState<CustomAgentToolInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorBusy, setEditorBusy] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CustomAgent | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [chatBusy, setChatBusy] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const editRequest = useRef(0);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [agents, toolList] = await Promise.all([api.customAgents(), api.customAgentTools()]);
      setData(agents);
      setTools(toolList.tools);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const agents = data?.customAgents ?? [];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return agents;
    return agents.filter(
      (agent) =>
        agent.name.toLowerCase().includes(q) ||
        agent.description.toLowerCase().includes(q) ||
        agent.tools.some((tool) => tool.toLowerCase().includes(q)),
    );
  }, [agents, query]);

  const applyAgents = (next: CustomAgent[]) => setData((prev) => (prev ? { ...prev, customAgents: next, count: next.length } : prev));

  const openCreate = () => {
    editRequest.current += 1;
    setEditorError(null);
    setEditor({ mode: "create", name: "", description: "", systemPrompt: "", tools: tools.map((tool) => tool.name) });
  };

  const openEdit = async (agent: CustomAgent) => {
    const request = ++editRequest.current;
    setEditorError(null);
    setEditor({
      mode: "edit",
      originalName: agent.name,
      name: agent.name,
      description: agent.description,
      systemPrompt: "",
      tools: agent.tools,
      loading: true,
    });
    try {
      const res = await api.customAgent(agent.name);
      if (request !== editRequest.current) return;
      setEditor({
        mode: "edit",
        originalName: res.customAgent.name,
        name: res.customAgent.name,
        description: res.customAgent.description,
        systemPrompt: res.systemPrompt,
        tools: res.customAgent.tools,
      });
    } catch (err) {
      if (request !== editRequest.current) return;
      setEditor((current) => (current ? { ...current, loading: false } : current));
      setEditorError((err as Error).message);
    }
  };

  const closeEditor = () => {
    editRequest.current += 1;
    if (editorBusy) return;
    setEditor(null);
    setEditorError(null);
  };

  const toggleTool = (name: string) => {
    setEditor((current) => {
      if (!current) return current;
      const selected = new Set(current.tools);
      if (selected.has(name)) selected.delete(name);
      else selected.add(name);
      return { ...current, tools: [...selected] };
    });
  };

  const setAllTools = (select: boolean) => {
    setEditor((current) => (current ? { ...current, tools: select ? tools.map((tool) => tool.name) : [] } : current));
  };

  const pickPromptFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      setEditor((current) => (current ? { ...current, systemPrompt: text } : current));
    } catch (err) {
      setEditorError((err as Error).message);
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const saveEditor = async () => {
    if (!editor) return;
    const name = editor.name.trim();
    const description = editor.description.trim();
    if (!name) return setEditorError("Custom agent name is required.");
    if (name.length > 70) return setEditorError("Custom agent name must be 70 characters or fewer.");
    if (!NAME_PATTERN.test(name)) {
      return setEditorError("Use lowercase letters, digits and single hyphens or underscores (for example: code-reviewer).");
    }
    if (!description) return setEditorError("Description is required.");
    if (description.length > 300) return setEditorError("Description must be 300 characters or fewer.");
    if (!editor.systemPrompt.trim()) return setEditorError("System prompt is required.");

    setEditorBusy(true);
    setEditorError(null);
    try {
      const res =
        editor.mode === "create"
          ? await api.createCustomAgent({ name, description, systemPrompt: editor.systemPrompt, tools: editor.tools })
          : await api.updateCustomAgent(editor.originalName ?? name, {
              newName: name !== editor.originalName ? name : undefined,
              description,
              systemPrompt: editor.systemPrompt,
              tools: editor.tools,
            });
      applyAgents(res.customAgents);
      setEditor(null);
      setNotice(`Saved “${res.customAgent.name}”.`);
    } catch (err) {
      setEditorError((err as Error).message);
    } finally {
      setEditorBusy(false);
    }
  };

  const startChat = async (agent: CustomAgent) => {
    setChatBusy(agent.name);
    setError(null);
    try {
      const { session } = await api.createSession({ customAgent: agent.name });
      navigate(`/chat/session=${session.id}`);
    } catch (err) {
      setError((err as Error).message);
      setChatBusy(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      const res = await api.deleteCustomAgent(deleteTarget.name);
      applyAgents(res.customAgents);
      setNotice(`Deleted “${deleteTarget.name}”.`);
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError((err as Error).message);
    } finally {
      setDeleteBusy(false);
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
          <h1>Custom agents</h1>
          <p>Full agents with their own instructions and tools. Start a chat with one.</p>
        </div>
        <button className="btn primary" onClick={() => navigate(-1)}>
          Done
        </button>
      </header>

      <main className="settings-main">
        <div className="skills-inner">
          <div className="settings-page-head">
            <div>
              <h2>Custom agents</h2>
              <p>
                Stored in <code>.mistgram/custom-agent</code> and registered in <code>custom-agent.json</code>. Each
                custom agent keeps its instructions in <code>system-prompt.md</code> and can use every tool you
                select.
              </p>
            </div>
            <div className="skills-actions">
              <button className="btn primary" onClick={openCreate} disabled={!tools.length}>
                <Plus size={15} /> New custom agent
              </button>
            </div>
          </div>

          {error && <div className="error-box">{error}</div>}
          {notice && (
            <div className="skill-notice">
              <Check size={15} />
              <span>{notice}</span>
              <button type="button" className="skill-notice-close" onClick={() => setNotice(null)} title="Dismiss">
                <X size={13} />
              </button>
            </div>
          )}

          <div className="settings-summary">
            <div className="settings-summary-item">
              <span>Custom agents</span>
              <strong>{data?.count ?? 0}</strong>
            </div>
            <div className="settings-summary-item wide">
              <span>Registry</span>
              <strong>{data?.registryFile ?? "—"}</strong>
            </div>
          </div>

          <div className="search">
            <Search size={16} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search custom agents…" />
            {query && (
              <button className="icon-btn" onClick={() => setQuery("")} title="Clear search">
                <X size={14} />
              </button>
            )}
          </div>

          {loading ? (
            <div className="loading-block">
              <span className="spinner" />
              <span>Loading custom agents…</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="skill-empty">
              <Bot size={28} />
              <strong>{agents.length ? "No custom agents match your search" : "No custom agents yet"}</strong>
              <span>
                {agents.length
                  ? "Try a different name, description or tool."
                  : "Create a full agent with its own system prompt and tool access."}
              </span>
              {!agents.length && (
                <div className="skills-actions">
                  <button className="btn primary" onClick={openCreate} disabled={!tools.length}>
                    <Plus size={15} /> Create custom agent
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="skills-list">
              {filtered.map((agent) => (
                <div className="skill-card" key={agent.name}>
                  <div className="skill-card-main">
                    <div className="skill-card-title">
                      <span className="skill-card-name">{agent.name}</span>
                      <span className="badge">{agent.tools.length} tools</span>
                    </div>
                    <p className="skill-card-desc">{agent.description || "No description"}</p>
                    <div className="skill-card-path" title={agent.systemPromptPath}>
                      {agent.systemPromptPath}
                    </div>
                  </div>
                  <div className="skill-card-actions">
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => void startChat(agent)}
                      title="Start chat with this custom agent"
                      aria-label={`Chat with ${agent.name}`}
                      disabled={chatBusy !== null}
                    >
                      <MessageSquare size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => void openEdit(agent)}
                      title="Edit custom agent"
                      aria-label={`Edit ${agent.name}`}
                    >
                      <Pencil size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn skill-delete"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(agent);
                      }}
                      title="Delete custom agent"
                      aria-label={`Delete ${agent.name}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>

      {editor && (
        <div className="confirm-overlay" onClick={closeEditor}>
          <div
            className="confirm-dialog skill-editor subagent-editor"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={editor.mode === "create" ? "New custom agent" : "Edit custom agent"}
          >
            <div className="details-head">
              <div>
                <div className="confirm-title">{editor.mode === "create" ? "New custom agent" : "Edit custom agent"}</div>
                <div className="details-subtitle">
                  Name, description and instructions are stored in <code>custom-agent.json</code> and{" "}
                  <code>system-prompt.md</code>.
                </div>
              </div>
              <button className="icon-btn" onClick={closeEditor} disabled={editorBusy} title="Close" aria-label="Close">
                <X size={16} />
              </button>
            </div>

            <div className="skill-editor-body">
              <div className="settings-form-grid">
                <div className="field">
                  <label>Name</label>
                  <input
                    autoFocus={editor.mode === "create"}
                    value={editor.name}
                    onChange={(event) => setEditor({ ...editor, name: event.target.value })}
                    placeholder="code-reviewer"
                    disabled={editorBusy || editor.loading}
                  />
                </div>
                <div className="field">
                  <label>Description</label>
                  <input
                    value={editor.description}
                    onChange={(event) => setEditor({ ...editor, description: event.target.value })}
                    placeholder="What this custom agent is responsible for"
                    maxLength={300}
                    disabled={editorBusy || editor.loading}
                  />
                </div>
              </div>
              <div className="hint">
                Lowercase letters, digits and single hyphens or underscores. Maximum 70 characters. Start a chat
                with this agent to use it as the main agent.
              </div>

              <div className="subagent-editor-section">
                <div className="subagent-editor-head">
                  <label>Tools</label>
                  <div className="subagent-tool-actions">
                    <button type="button" className="btn tiny" onClick={() => setAllTools(true)} disabled={editorBusy}>
                      Select all
                    </button>
                    <button type="button" className="btn tiny" onClick={() => setAllTools(false)} disabled={editorBusy}>
                      Clear
                    </button>
                  </div>
                </div>
                <div className="subagent-tool-grid">
                  {tools.map((tool) => (
                    <label key={tool.name} className="subagent-tool-option" title={tool.description}>
                      <input
                        type="checkbox"
                        checked={editor.tools.includes(tool.name)}
                        onChange={() => toggleTool(tool.name)}
                        disabled={editorBusy || editor.loading}
                      />
                      <span className="subagent-tool-name">
                        <Wrench size={13} /> {tool.name}
                      </span>
                    </label>
                  ))}
                </div>
                <div className="hint">
                  Custom agents are full main agents, so every tool is available. <code>read_image</code> is only
                  active when the selected model accepts image input.
                </div>
              </div>

              <div className="field">
                <div className="subagent-editor-head">
                  <label>System prompt</label>
                  <button
                    type="button"
                    className="btn tiny"
                    onClick={() => fileRef.current?.click()}
                    disabled={editorBusy || editor.loading}
                  >
                    <Upload size={13} /> Upload file
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".md,.markdown,.txt,text/plain,text/markdown"
                    hidden
                    onChange={(event) => void pickPromptFile(event.target.files?.[0])}
                  />
                </div>
                <textarea
                  className="skill-textarea"
                  value={editor.systemPrompt}
                  onChange={(event) => setEditor({ ...editor, systemPrompt: event.target.value })}
                  placeholder={
                    editor.loading
                      ? "Loading system prompt…"
                      : "You are a focused code reviewer. Follow these instructions…"
                  }
                  disabled={editorBusy || editor.loading}
                  spellCheck={false}
                />
              </div>
              {editorError && <div className="error-box">{editorError}</div>}
            </div>

            <div className="details-actions">
              <button className="btn" onClick={closeEditor} disabled={editorBusy}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void saveEditor()} disabled={editorBusy || editor.loading}>
                {editorBusy ? "Saving…" : editor.mode === "create" ? "Create custom agent" : "Save changes"}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="confirm-overlay" onClick={() => !deleteBusy && setDeleteTarget(null)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Delete custom agent?</div>
            <div className="confirm-text">
              “{deleteTarget.name}” and its <code>system-prompt.md</code> will be permanently deleted.
            </div>
            {deleteError && <div className="error-box">{deleteError}</div>}
            <div className="confirm-actions">
              <button className="btn" onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>
                Cancel
              </button>
              <button className="btn danger" onClick={() => void confirmDelete()} disabled={deleteBusy}>
                {deleteBusy ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
