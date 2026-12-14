import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Check,
  Copy,
  FileJson,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api } from "../lib/api.ts";
import { copyText } from "../lib/clipboard.ts";
import type { Skill, SkillsResponse } from "../lib/types.ts";

const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

interface EditorState {
  mode: "create" | "edit";
  originalName?: string;
  name: string;
  description: string;
  content: string;
  loading?: boolean;
}

export function SkillsPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<SkillsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [repairing, setRepairing] = useState(false);

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorBusy, setEditorBusy] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<Skill | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSummary, setImportSummary] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const editRequest = useRef(0);

  const [copied, setCopied] = useState<string | null>(null);
  const copyTimer = useRef<number | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.skills();
      setData(res);
      if (res.repaired) setNotice("The skills folder or registry was missing. Mistgram recreated it.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    };
  }, []);

  const skills = data?.skills ?? [];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (skill) =>
        skill.name.toLowerCase().includes(q) ||
        skill.description.toLowerCase().includes(q) ||
        skill.path.toLowerCase().includes(q),
    );
  }, [skills, query]);

  const applySkills = (next: Skill[]) => {
    setData((prev) => (prev ? { ...prev, skills: next, count: next.length } : prev));
  };

  const copyValue = async (value: string, key: string) => {
    if (!(await copyText(value))) return;
    setCopied(key);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(null), 1600);
  };

  const openCreate = () => {
    editRequest.current += 1;
    setEditorError(null);
    setEditor({ mode: "create", name: "", description: "", content: "" });
  };

  const openEdit = async (skill: Skill) => {
    const request = ++editRequest.current;
    setEditorError(null);
    setEditor({
      mode: "edit",
      originalName: skill.name,
      name: skill.name,
      description: skill.description,
      content: "",
      loading: true,
    });
    try {
      const res = await api.skill(skill.name);
      if (request !== editRequest.current) return;
      setEditor({
        mode: "edit",
        originalName: res.skill.name,
        name: res.skill.name,
        description: res.skill.description,
        content: res.content,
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

  const saveEditor = async () => {
    if (!editor) return;
    const name = editor.name.trim();
    const description = editor.description.trim();
    if (!name) return setEditorError("Skill name is required.");
    if (name.length > 70) return setEditorError("Skill name must be 70 characters or fewer.");
    if (!NAME_PATTERN.test(name)) {
      return setEditorError("Use lowercase letters, numbers and single hyphens (for example: pdf-processing).");
    }
    if (!description) return setEditorError("Description is required.");
    if (description.length > 300) return setEditorError("Description must be 300 characters or fewer.");

    setEditorBusy(true);
    setEditorError(null);
    try {
      const res =
        editor.mode === "create"
          ? await api.createSkill({ name, description, content: editor.content })
          : await api.updateSkill(editor.originalName ?? name, {
              newName: name !== editor.originalName ? name : undefined,
              description,
              content: editor.content,
            });
      applySkills(res.skills);
      setEditor(null);
      setNotice(`Saved “${res.skill.name}”.`);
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
      const res = await api.deleteSkill(deleteTarget.name);
      applySkills(res.skills);
      setNotice(
        res.external
          ? `Removed “${deleteTarget.name}” from the registry. Its external files were not touched.`
          : `Deleted “${deleteTarget.name}”.`,
      );
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError((err as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const repair = async () => {
    setRepairing(true);
    setError(null);
    try {
      const res = await api.repairSkills();
      setData(res);
      setNotice(res.repaired ? "Recreated the skills folder and registry." : "The skills store is healthy.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRepairing(false);
    }
  };

  const pickImportFile = async (file: File | undefined) => {
    if (!file) return;
    setImportError(null);
    setImportSummary(null);
    try {
      setImportText(await file.text());
    } catch (err) {
      setImportError((err as Error).message);
    } finally {
      if (importRef.current) importRef.current.value = "";
    }
  };

  const runImport = async () => {
    setImportError(null);
    setImportSummary(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(importText);
    } catch {
      setImportError("That is not valid JSON. Paste the contents of a skills.json file.");
      return;
    }
    setImportBusy(true);
    try {
      const res = await api.importSkills(parsed);
      applySkills(res.skills);
      const summary = `Imported ${res.imported} skill${res.imported === 1 ? "" : "s"}${
        res.skipped ? `, skipped ${res.skipped}` : ""
      }.`;
      if (res.errors.length) {
        setImportSummary(summary);
        setImportError(res.errors.join("\n"));
      } else {
        setImportOpen(false);
        setImportText("");
        setNotice(summary);
      }
    } catch (err) {
      setImportError((err as Error).message);
    } finally {
      setImportBusy(false);
    }
  };

  const externalCount = skills.filter((skill) => skill.external).length;
  const registryState = data ? (data.registryValid && data.registryExists ? "ok" : "needs repair") : "—";

  return (
    <div className="settings-page">
      <header className="settings-topbar">
        <button className="settings-back" onClick={() => navigate(-1)} title="Back">
          <ArrowLeft size={17} />
          <span>Back</span>
        </button>
        <div className="settings-heading">
          <h1>Skills</h1>
          <p>Reusable procedures the agent can discover, read, and follow.</p>
        </div>
        <button className="btn primary" onClick={() => navigate(-1)}>
          Done
        </button>
      </header>

      <main className="settings-main">
        <div className="skills-inner">
          <div className="settings-page-head">
            <div>
              <h2>Skills</h2>
              <p>
                Skills live in <code>.mistgram/skills</code> and are registered in <code>skills.json</code>. The agent
                finds them with <code>list_skills</code> and reads each SKILL.md with <code>file_read</code>.
              </p>
            </div>
            <div className="skills-actions">
              <button className="btn" onClick={() => setImportOpen(true)}>
                <FileJson size={15} /> Import skills.json
              </button>
              <button className="btn primary" onClick={openCreate}>
                <Plus size={15} /> New skill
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
              <span>Skills</span>
              <strong>{data?.count ?? 0}</strong>
            </div>
            <div className="settings-summary-item">
              <span>External</span>
              <strong>{externalCount}</strong>
            </div>
            <div className="settings-summary-item wide">
              <span>Registry</span>
              <strong>{registryState}</strong>
            </div>
          </div>

          <section className="settings-card">
            <div className="settings-card-head">
              <div>
                <h3>Storage</h3>
                <p>If the folder or registry is deleted, Mistgram recreates it automatically on the next read.</p>
              </div>
              <button className="btn" onClick={() => void repair()} disabled={repairing}>
                <RefreshCw size={15} /> {repairing ? "Repairing…" : "Repair / rescan"}
              </button>
            </div>
            <div className="settings-card-body">
              <dl className="settings-meta">
                <div>
                  <dt>Skills directory</dt>
                  <dd>{data?.skillsDir ?? "—"}</dd>
                </div>
                <div>
                  <dt>Registry file</dt>
                  <dd>{data?.skillsFile ?? "—"}</dd>
                </div>
                <div>
                  <dt>Status</dt>
                  <dd>
                    {data
                      ? `${data.count} skills · directory ${data.directoryExists ? "ok" : "missing"} · registry ${registryState}`
                      : "—"}
                  </dd>
                </div>
              </dl>
              <div className="hint">
                skills.json stores each skill&apos;s name, description and absolute SKILL.md path. Manual edits are
                reconciled with the folders on disk.
              </div>
            </div>
          </section>

          <div className="search">
            <Search size={16} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search skills…" />
            {query && (
              <button className="icon-btn" onClick={() => setQuery("")} title="Clear search">
                <X size={14} />
              </button>
            )}
          </div>

          {loading ? (
            <div className="loading-block">
              <span className="spinner" />
              <span>Loading skills…</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="skill-empty">
              <Sparkles size={28} />
              <strong>{skills.length ? "No skills match your search" : "No skills yet"}</strong>
              <span>
                {skills.length
                  ? "Try a different name, description or path."
                  : "Create one here, import a skills.json file, or ask the agent to build a skill and save it with create_skill."}
              </span>
              {!skills.length && (
                <div className="skills-actions">
                  <button className="btn" onClick={() => setImportOpen(true)}>
                    <FileJson size={15} /> Import skills.json
                  </button>
                  <button className="btn primary" onClick={openCreate}>
                    <Plus size={15} /> Create skill
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="skills-list">
              {filtered.map((skill) => (
                <div className="skill-card" key={skill.name}>
                  <div className="skill-card-main">
                    <div className="skill-card-title">
                      <span className="skill-card-name">{skill.name}</span>
                      {skill.external && <span className="badge warn">external</span>}
                    </div>
                    <p className="skill-card-desc">{skill.description || "No description"}</p>
                    <div className="skill-card-path" title={skill.path}>
                      {skill.path}
                    </div>
                  </div>
                  <div className="skill-card-actions">
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => void copyValue(skill.path, skill.name)}
                      title="Copy SKILL.md path"
                      aria-label={`Copy path for ${skill.name}`}
                    >
                      {copied === skill.name ? <Check size={15} /> : <Copy size={15} />}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => void openEdit(skill)}
                      title="Edit skill"
                      aria-label={`Edit ${skill.name}`}
                    >
                      <Pencil size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn skill-delete"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(skill);
                      }}
                      title="Delete skill"
                      aria-label={`Delete ${skill.name}`}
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
            className="confirm-dialog skill-editor"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={editor.mode === "create" ? "New skill" : "Edit skill"}
          >
            <div className="details-head">
              <div>
                <div className="confirm-title">{editor.mode === "create" ? "New skill" : "Edit skill"}</div>
                <div className="details-subtitle">
                  {editor.mode === "create"
                    ? "Mistgram writes SKILL.md and adds the skill to skills.json."
                    : "Edit the description or the full SKILL.md. Renaming moves the skill folder."}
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
                    placeholder="pdf-processing"
                    disabled={editorBusy || editor.loading}
                  />
                </div>
                <div className="field">
                  <label>Description</label>
                  <input
                    value={editor.description}
                    onChange={(event) => setEditor({ ...editor, description: event.target.value })}
                    placeholder="What this skill does and when to use it"
                    maxLength={300}
                    disabled={editorBusy || editor.loading}
                  />
                </div>
              </div>
              <div className="hint">
                Lowercase letters, numbers and single hyphens. Maximum 70 characters. Name and description are stored
                in skills.json and used by the Skills page and list_skills; they are not added to SKILL.md.
              </div>
              <div className="field">
                <label>SKILL.md</label>
                <textarea
                  className="skill-textarea"
                  value={editor.content}
                  onChange={(event) => setEditor({ ...editor, content: event.target.value })}
                  placeholder={
                    editor.loading
                      ? "Loading SKILL.md…"
                      : "# My Skill\n\nDescribe when to use this skill, the steps to follow, and any reference files."
                  }
                  disabled={editorBusy || editor.loading}
                  spellCheck={false}
                />
              </div>
              <div className="hint">
                SKILL.md is saved exactly as written. Reference files can live beside it.
              </div>
              {editorError && <div className="error-box">{editorError}</div>}
            </div>

            <div className="details-actions">
              <button className="btn" onClick={closeEditor} disabled={editorBusy}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void saveEditor()} disabled={editorBusy || editor.loading}>
                {editorBusy ? "Saving…" : editor.mode === "create" ? "Create skill" : "Save changes"}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="confirm-overlay" onClick={() => !deleteBusy && setDeleteTarget(null)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Delete skill?</div>
            <div className="confirm-text">
              “{deleteTarget.name}” will be removed from the registry
              {deleteTarget.external
                ? ". Its files live outside the Mistgram skills folder and will not be touched."
                : " and its folder will be deleted."}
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

      {importOpen && (
        <div className="confirm-overlay" onClick={() => !importBusy && setImportOpen(false)}>
          <div
            className="confirm-dialog skill-editor"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Import skills.json"
          >
            <div className="details-head">
              <div>
                <div className="confirm-title">Import skills.json</div>
                <div className="details-subtitle">
                  Choose a registry file or paste its JSON. Skills outside the skills folder are copied into it.
                </div>
              </div>
              <button
                className="icon-btn"
                onClick={() => setImportOpen(false)}
                disabled={importBusy}
                title="Close"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            <div className="skill-editor-body">
              <input
                ref={importRef}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={(event) => void pickImportFile(event.target.files?.[0])}
              />
              <div className="spread">
                <span className="subhead">Registry JSON</span>
                <button className="btn" onClick={() => importRef.current?.click()} disabled={importBusy}>
                  <Upload size={15} /> Choose file
                </button>
              </div>
              <textarea
                className="skill-textarea skill-import-text"
                value={importText}
                onChange={(event) => setImportText(event.target.value)}
                placeholder={'{\n  "skills": [\n    {\n      "name": "my-skill",\n      "description": "What it does",\n      "path": "/absolute/path/to/my-skill/SKILL.md"\n    }\n  ]\n}'}
                disabled={importBusy}
                spellCheck={false}
              />
              {importSummary && <div className="skill-notice"><Check size={15} /><span>{importSummary}</span></div>}
              {importError && <div className="error-box">{importError}</div>}
            </div>

            <div className="details-actions">
              <button className="btn" onClick={() => setImportOpen(false)} disabled={importBusy}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void runImport()} disabled={importBusy || !importText.trim()}>
                {importBusy ? "Importing…" : "Import"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
