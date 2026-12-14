import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Boxes,
  Check,
  Copy,
  Download,
  Maximize2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { api, formatBytes } from "../lib/api.ts";
import { copyText } from "../lib/clipboard.ts";
import { connectGlobal } from "../lib/ws.ts";
import { ARTIFACT_TYPES, type Artifact, type ArtifactType, type ArtifactsResponse } from "../lib/types.ts";
import { ArtifactPreview } from "../components/ArtifactPreview.tsx";

interface EditorState {
  artifact: Artifact | null;
  filePath: string;
  title: string;
  description: string;
  type: ArtifactType;
}

export function ArtifactsPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<ArtifactsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<ArtifactType | "all">("all");
  const [copied, setCopied] = useState<string | null>(null);

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorBusy, setEditorBusy] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Artifact | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [selected, setSelected] = useState<Artifact | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    api
      .artifacts()
      .then(setData)
      .catch((err) => setError((err as Error).message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);
  useEffect(
    () =>
      connectGlobal((event) => {
        if (event.type === "assets" && event.asset === "artifacts") load();
      }),
    [load],
  );

  const artifacts = data?.artifacts ?? [];
  const filtered = useMemo(() => {
    const value = query.trim().toLowerCase();
    return artifacts.filter((artifact) => {
      if (typeFilter !== "all" && artifact.type !== typeFilter) return false;
      if (!value) return true;
      return (
        artifact.title.toLowerCase().includes(value) ||
        artifact.description.toLowerCase().includes(value) ||
        artifact.filename.toLowerCase().includes(value)
      );
    });
  }, [artifacts, query, typeFilter]);

  const openCreate = () => {
    setEditorError(null);
    setEditor({ artifact: null, filePath: "", title: "", description: "", type: "markdown" });
  };

  const openEdit = (artifact: Artifact) => {
    setEditorError(null);
    setEditor({
      artifact,
      filePath: artifact.file,
      title: artifact.title,
      description: artifact.description,
      type: artifact.type,
    });
  };

  const saveEditor = async () => {
    if (!editor) return;
    setEditorBusy(true);
    setEditorError(null);
    try {
      if (editor.artifact) {
        await api.updateArtifact(editor.artifact.id, {
          title: editor.title,
          description: editor.description,
        });
        const updated = { ...editor.artifact, title: editor.title, description: editor.description };
        setSelected((current) => (current?.id === updated.id ? updated : current));
        setNotice(`Updated “${editor.title}”.`);
      } else {
        await api.createArtifact({
          filePath: editor.filePath,
          title: editor.title,
          description: editor.description,
          type: editor.type,
        });
        setNotice(`Saved “${editor.title}”.`);
      }
      setEditor(null);
      load();
    } catch (err) {
      setEditorError((err as Error).message);
    } finally {
      setEditorBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await api.deleteArtifact(deleteTarget.id);
      setSelected((current) => (current?.id === deleteTarget.id ? null : current));
      setNotice(`Deleted “${deleteTarget.title}”.`);
      setDeleteTarget(null);
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const copy = async (artifact: Artifact) => {
    if (!(await copyText(artifact.file))) return;
    setCopied(artifact.id);
    window.setTimeout(() => setCopied(null), 1600);
  };

  return (
    <div className="settings-page">
      <header className="settings-topbar">
        <button className="settings-back" onClick={() => navigate(-1)} title="Back">
          <ArrowLeft size={17} />
          <span>Back</span>
        </button>
        <div className="settings-heading">
          <h1>Artifacts</h1>
          <p>Reusable files the agent saved from your workspace.</p>
        </div>
        <button className="btn primary" onClick={() => navigate(-1)}>Done</button>
      </header>

      <main className="settings-main">
        <div className="skills-inner">
          <div className="settings-page-head">
            <div>
              <h2>Artifacts</h2>
              <p>
                Stored in <code>.mistgram/artifacts</code> and registered in <code>artifacts.json</code>. Each artifact
                keeps its original file in a folder named with its artifact id. Click an artifact to open a full preview.
              </p>
            </div>
            <div className="skills-actions">
              <button className="btn" onClick={load} disabled={loading}>
                <RefreshCw size={15} /> Refresh
              </button>
              <button className="btn primary" onClick={openCreate}>
                <Plus size={15} /> New artifact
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
              <span>Artifacts</span>
              <strong>{data?.count ?? 0}</strong>
            </div>
            <div className="settings-summary-item wide">
              <span>Storage</span>
              <strong className="mono-ellipsis">{data?.artifactsDir ?? "—"}</strong>
            </div>
          </div>

          <div className="asset-filters">
            <div className="search">
              <Search size={16} />
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search artifacts…" />
              {query && (
                <button className="icon-btn" onClick={() => setQuery("")} title="Clear search"><X size={14} /></button>
              )}
            </div>
            <select
              className="asset-select"
              value={typeFilter}
              onChange={(event) => setTypeFilter(event.target.value as ArtifactType | "all")}
              aria-label="Filter by type"
            >
              <option value="all">All types</option>
              {ARTIFACT_TYPES.map((type) => (
                <option key={type} value={type}>{type}</option>
              ))}
            </select>
          </div>

          {loading ? (
            <div className="loading-block"><span className="spinner" /> Loading artifacts…</div>
          ) : filtered.length === 0 ? (
            <div className="skill-empty">
              <Boxes size={28} />
              <strong>{artifacts.length ? "No artifacts match your search" : "No artifacts yet"}</strong>
              <span>
                {artifacts.length
                  ? "Try a different title, description or type."
                  : "Ask the agent to save a file with save_artifacts, or add an existing workspace file here."}
              </span>
              {!artifacts.length && (
                <button className="btn primary" onClick={openCreate}><Plus size={15} /> New artifact</button>
              )}
            </div>
          ) : (
            <div className="asset-grid">
              {filtered.map((artifact) => (
                <article className="asset-card" key={artifact.id}>
                  <button
                    type="button"
                    className="asset-card-preview"
                    onClick={() => setSelected(artifact)}
                    title={`Open ${artifact.title}`}
                    aria-label={`Open ${artifact.title}`}
                  >
                    <ArtifactPreview artifactId={artifact.id} initial={artifact} thumbnail />
                    <span className="asset-card-open-hint" aria-hidden="true">
                      <Maximize2 size={13} /> Open
                    </span>
                  </button>
                  <div className="asset-card-meta">
                    <button
                      type="button"
                      className="asset-card-title"
                      onClick={() => setSelected(artifact)}
                      title={artifact.title}
                    >
                      {artifact.title}
                    </button>
                    <p className="asset-card-desc">{artifact.description || artifact.filename}</p>
                    <div className="asset-card-foot">
                      <span className="asset-badge">{artifact.type}</span>
                      <span className="asset-muted">{formatBytes(artifact.size)}</span>
                      <span className="asset-muted">{new Date(artifact.updatedAt).toLocaleDateString()}</span>
                      <span className="asset-card-actions">
                        <button className="icon-btn" onClick={() => setSelected(artifact)} title="Open artifact">
                          <Maximize2 size={14} />
                        </button>
                        <button className="icon-btn" onClick={() => void copy(artifact)} title="Copy file path">
                          {copied === artifact.id ? <Check size={14} /> : <Copy size={14} />}
                        </button>
                        <a className="icon-btn" href={`/api/artifacts/${encodeURIComponent(artifact.id)}/download`} title="Download">
                          <Download size={14} />
                        </a>
                        <button className="icon-btn" onClick={() => openEdit(artifact)} title="Edit artifact">
                          <Pencil size={14} />
                        </button>
                        <button className="icon-btn skill-delete" onClick={() => setDeleteTarget(artifact)} title="Delete artifact">
                          <Trash2 size={14} />
                        </button>
                      </span>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </main>

      {selected && (
        <div
          className="confirm-overlay artifact-modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={selected.title}
          onClick={() => setSelected(null)}
        >
          <div className="artifact-modal" onClick={(event) => event.stopPropagation()}>
            <ArtifactPreview
              artifactId={selected.id}
              initial={selected}
              full
              onClose={() => setSelected(null)}
            />
          </div>
        </div>
      )}

      {editor && (
        <div className="confirm-overlay" onClick={() => !editorBusy && setEditor(null)}>
          <div className="confirm-dialog asset-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">{editor.artifact ? "Edit artifact" : "New artifact"}</div>
            <div className="confirm-text">
              {editor.artifact
                ? "Update the title and description. The stored file does not change."
                : "Copy an existing workspace file into the artifacts store."}
            </div>
            {!editor.artifact && (
              <div className="field">
                <label>Workspace file path (absolute)</label>
                <input
                  value={editor.filePath}
                  onChange={(event) => setEditor({ ...editor, filePath: event.target.value })}
                  placeholder="/Users/you/project/report.md"
                  disabled={editorBusy}
                />
              </div>
            )}
            <div className="field">
              <label>Title</label>
              <input
                value={editor.title}
                onChange={(event) => setEditor({ ...editor, title: event.target.value })}
                disabled={editorBusy}
              />
            </div>
            <div className="field">
              <label>Description</label>
              <textarea
                value={editor.description}
                onChange={(event) => setEditor({ ...editor, description: event.target.value })}
                rows={3}
                disabled={editorBusy}
              />
            </div>
            <div className="field">
              <label>Type</label>
              <select
                className="asset-select full"
                value={editor.type}
                onChange={(event) => setEditor({ ...editor, type: event.target.value as ArtifactType })}
                disabled={editorBusy || Boolean(editor.artifact)}
              >
                {ARTIFACT_TYPES.map((type) => (
                  <option key={type} value={type}>{type}</option>
                ))}
              </select>
            </div>
            {editorError && <div className="error-box">{editorError}</div>}
            <div className="confirm-actions">
              <button className="btn" onClick={() => setEditor(null)} disabled={editorBusy}>Cancel</button>
              <button className="btn primary" onClick={() => void saveEditor()} disabled={editorBusy}>
                {editorBusy ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="confirm-overlay" onClick={() => !deleteBusy && setDeleteTarget(null)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Delete artifact?</div>
            <div className="confirm-text">“{deleteTarget.title}” and its stored file will be permanently deleted.</div>
            <div className="confirm-actions">
              <button className="btn" onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>Cancel</button>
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
