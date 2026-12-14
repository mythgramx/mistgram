import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Bot, Check, Pencil, Plus, Search, Trash2, Upload, Wrench, X } from "lucide-react";
import { api } from "../lib/api.ts";
import type { SubAgent, SubAgentToolInfo, SubAgentsResponse } from "../lib/types.ts";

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

export function SubAgentsPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<SubAgentsResponse | null>(null);
  const [tools, setTools] = useState<SubAgentToolInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorBusy, setEditorBusy] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SubAgent | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const editRequest = useRef(0);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [agents, toolList] = await Promise.all([api.subAgents(), api.subAgentTools()]);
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

  const agents = data?.subAgents ?? [];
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

  const applyAgents = (next: SubAgent[]) => setData((prev) => (prev ? { ...prev, subAgents: next, count: next.length } : prev));

  const openCreate = () => {
    editRequest.current += 1;
    setEditorError(null);
    setEditor({ mode: "create", name: "", description: "", systemPrompt: "", tools: tools.map((tool) => tool.name) });
  };

  const openEdit = async (agent: SubAgent) => {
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
      const res = await api.subAgent(agent.name);
      if (request !== editRequest.current) return;
      setEditor({
        mode: "edit",
        originalName: res.subAgent.name,
        name: res.subAgent.name,
        description: res.subAgent.description,
        systemPrompt: res.systemPrompt,
        tools: res.subAgent.tools,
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
    if (!name) return setEditorError("Sub-agent name is required.");
    if (name.length > 70) return setEditorError("Sub-agent name must be 70 characters or fewer.");
    if (!NAME_PATTERN.test(name)) {
      return setEditorError("Use lowercase letters, digits and single hyphens or underscores (for example: web-researcher).");
    }
    if (!description) return setEditorError("Description is required.");
    if (description.length > 300) return setEditorError("Description must be 300 characters or fewer.");
    if (!editor.systemPrompt.trim()) return setEditorError("System prompt is required.");

    setEditorBusy(true);
    setEditorError(null);
    try {
      const res =
        editor.mode === "create"
          ? await api.createSubAgent({ name, description, systemPrompt: editor.systemPrompt, tools: editor.tools })
          : await api.updateSubAgent(editor.originalName ?? name, {
              newName: name !== editor.originalName ? name : undefined,
              description,
              systemPrompt: editor.systemPrompt,
              tools: editor.tools,
            });
      applyAgents(res.subAgents);
      setEditor(null);
      setNotice(`Saved “${res.subAgent.name}”.`);
    } catch (err) {
      setEditorError((err as Error).message);
    } finally {
      setEditorBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      const res = await api.deleteSubAgent(deleteTarget.name);
      applyAgents(res.subAgents);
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
          <h1>Sub-agents</h1>
          <p>Specialized helpers the main agent can call for focused tasks.</p>
        </div>
        <button className="btn primary" onClick={() => navigate(-1)}>
          Done
        </button>
      </header>

      <main className="settings-main">
        <div className="skills-inner">
          <div className="settings-page-head">
            <div>
              <h2>Sub-agents</h2>
              <p>
                Stored in <code>.mistgram/sub-agent</code> and registered in <code>sub-agent.json</code>. Each
                sub-agent keeps its instructions in <code>system-prompt.md</code> and can only use the tools you
                select.
              </p>
            </div>
            <div className="skills-actions">
              <button className="btn primary" onClick={openCreate} disabled={!tools.length}>
                <Plus size={15} /> New sub-agent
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
              <span>Sub-agents</span>
              <strong>{data?.count ?? 0}</strong>
            </div>
            <div className="settings-summary-item wide">
              <span>Registry</span>
              <strong>{data?.registryFile ?? "—"}</strong>
            </div>
          </div>

          <div className="search">
            <Search size={16} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search sub-agents…" />
            {query && (
              <button className="icon-btn" onClick={() => setQuery("")} title="Clear search">
                <X size={14} />
              </button>
            )}
          </div>

          {loading ? (
            <div className="loading-block">
              <span className="spinner" />
              <span>Loading sub-agents…</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="skill-empty">
              <Bot size={28} />
              <strong>{agents.length ? "No sub-agents match your search" : "No sub-agents yet"}</strong>
              <span>
                {agents.length
                  ? "Try a different name, description or tool."
                  : "Create a focused helper here, or ask the main agent to create one with create_sub_agent."}
              </span>
              {!agents.length && (
                <div className="skills-actions">
                  <button className="btn primary" onClick={openCreate} disabled={!tools.length}>
                    <Plus size={15} /> Create sub-agent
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
                      onClick={() => void openEdit(agent)}
                      title="Edit sub-agent"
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
                      title="Delete sub-agent"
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
            aria-label={editor.mode === "create" ? "New sub-agent" : "Edit sub-agent"}
          >
            <div className="details-head">
              <div>
                <div className="confirm-title">{editor.mode === "create" ? "New sub-agent" : "Edit sub-agent"}</div>
                <div className="details-subtitle">
                  Name, description and instructions are stored in <code>sub-agent.json</code> and{" "}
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
                    placeholder="web-researcher"
                    disabled={editorBusy || editor.loading}
                  />
                </div>
                <div className="field">
                  <label>Description</label>
                  <input
                    value={editor.description}
                    onChange={(event) => setEditor({ ...editor, description: event.target.value })}
                    placeholder="What this sub-agent is responsible for"
                    maxLength={300}
                    disabled={editorBusy || editor.loading}
                  />
                </div>
              </div>
              <div className="hint">
                Lowercase letters, digits and single hyphens or underscores. Maximum 70 characters. The main agent
                calls it by this name with <code>call_sub_agents</code>.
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
                  <code>read_image</code> is only active when the selected model accepts image input.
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
                      : "You are a focused research assistant. Follow these instructions…"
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
                {editorBusy ? "Saving…" : editor.mode === "create" ? "Create sub-agent" : "Save changes"}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="confirm-overlay" onClick={() => !deleteBusy && setDeleteTarget(null)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Delete sub-agent?</div>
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
