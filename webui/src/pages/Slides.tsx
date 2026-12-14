import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Check,
  Download,
  Maximize2,
  Pencil,
  Presentation,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api.ts";
import { connectGlobal } from "../lib/ws.ts";
import type { SlideProject, SlidesResponse } from "../lib/types.ts";
import { DownloadSlidesDialog, SlideFrame, SlideViewer } from "../components/SlideViewer.tsx";

export function SlidesPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<SlidesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [viewing, setViewing] = useState<SlideProject | null>(null);
  const [downloadTarget, setDownloadTarget] = useState<SlideProject | null>(null);
  const [renameTarget, setRenameTarget] = useState<SlideProject | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SlideProject | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    api
      .slides()
      .then(setData)
      .catch((err) => setError((err as Error).message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);
  useEffect(
    () =>
      connectGlobal((event) => {
        if (event.type === "assets" && event.asset === "slides") load();
      }),
    [load],
  );

  const projects = data?.projects ?? [];
  const filtered = useMemo(() => {
    const value = query.trim().toLowerCase();
    if (!value) return projects;
    return projects.filter(
      (project) => project.name.toLowerCase().includes(value) || project.description.toLowerCase().includes(value),
    );
  }, [projects, query]);

  const saveRename = async () => {
    if (!renameTarget) return;
    setRenameBusy(true);
    try {
      await api.renameSlideProject(renameTarget.id, renameValue);
      setNotice(`Renamed to “${renameValue}”.`);
      setRenameTarget(null);
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRenameBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await api.deleteSlideProject(deleteTarget.id);
      setNotice(`Deleted “${deleteTarget.name}”.`);
      setDeleteTarget(null);
      load();
    } catch (err) {
      setError((err as Error).message);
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
          <h1>Slides</h1>
          <p>HTML slide projects created by the agent.</p>
        </div>
        <button className="btn primary" onClick={() => navigate(-1)}>Done</button>
      </header>

      <main className="settings-main">
        <div className="skills-inner">
          <div className="settings-page-head">
            <div>
              <h2>Slide projects</h2>
              <p>
                Stored in <code>.mistgram/slides</code> and registered in <code>slides.json</code>. Each slide is a
                1280×720 HTML file with its own slide id.
              </p>
            </div>
            <div className="skills-actions">
              <button className="btn" onClick={load} disabled={loading}>
                <RefreshCw size={15} /> Refresh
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
              <span>Projects</span>
              <strong>{data?.count ?? 0}</strong>
            </div>
            <div className="settings-summary-item">
              <span>Slides</span>
              <strong>{projects.reduce((count, project) => count + project.slides.length, 0)}</strong>
            </div>
            <div className="settings-summary-item wide">
              <span>Storage</span>
              <strong className="mono-ellipsis">{data?.slidesDir ?? "—"}</strong>
            </div>
          </div>

          <div className="search">
            <Search size={16} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search slide projects…" />
            {query && (
              <button className="icon-btn" onClick={() => setQuery("")} title="Clear search"><X size={14} /></button>
            )}
          </div>

          {loading ? (
            <div className="loading-block"><span className="spinner" /> Loading slide projects…</div>
          ) : filtered.length === 0 ? (
            <div className="skill-empty">
              <Presentation size={28} />
              <strong>{projects.length ? "No projects match your search" : "No slide projects yet"}</strong>
              <span>
                {projects.length
                  ? "Try a different project name."
                  : "Ask the agent to write HTML slides and group them with organize_slides. The project appears here automatically."}
              </span>
            </div>
          ) : (
            <div className="asset-grid">
              {filtered.map((project) => (
                <article className="asset-card slide-card" key={project.id}>
                  <button
                    type="button"
                    className="slide-card-preview"
                    onClick={() => setViewing(project)}
                    title="Present slides"
                  >
                    {project.slides.length ? (
                      <SlideFrame project={project} index={0} compact />
                    ) : (
                      <div className="asset-empty">No slides</div>
                    )}
                    <span className="slide-card-overlay"><Maximize2 size={16} /> Present</span>
                  </button>
                  <div className="asset-card-meta">
                    <div className="asset-card-title" title={project.name}>{project.name}</div>
                    <div className="asset-card-foot">
                      <span className="asset-badge">{project.slides.length} slides</span>
                      <span className="asset-muted">{new Date(project.updatedAt).toLocaleDateString()}</span>
                      <span className="asset-card-actions">
                        <button className="icon-btn" onClick={() => setDownloadTarget(project)} title="Download slides">
                          <Download size={14} />
                        </button>
                        <button
                          className="icon-btn"
                          onClick={() => {
                            setRenameTarget(project);
                            setRenameValue(project.name);
                          }}
                          title="Rename project"
                        >
                          <Pencil size={14} />
                        </button>
                        <button className="icon-btn skill-delete" onClick={() => setDeleteTarget(project)} title="Delete project">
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

      {viewing && (
        <div className="confirm-overlay" onClick={() => setViewing(null)}>
          <div className="confirm-dialog asset-dialog wide slide-present-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="asset-dialog-head">
              <div>
                <div className="confirm-title">{viewing.name}</div>
                <div className="confirm-text">{viewing.slides.length} slides</div>
              </div>
              <button className="icon-btn" onClick={() => setViewing(null)} title="Close"><X size={15} /></button>
            </div>
            <SlideViewer project={viewing} />
          </div>
        </div>
      )}

      {downloadTarget && <DownloadSlidesDialog project={downloadTarget} onClose={() => setDownloadTarget(null)} />}

      {renameTarget && (
        <div className="confirm-overlay" onClick={() => !renameBusy && setRenameTarget(null)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Rename slide project</div>
            <div className="field">
              <label>Project name</label>
              <input
                autoFocus
                value={renameValue}
                onChange={(event) => setRenameValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void saveRename();
                  if (event.key === "Escape") setRenameTarget(null);
                }}
                disabled={renameBusy}
              />
            </div>
            <div className="confirm-actions">
              <button className="btn" onClick={() => setRenameTarget(null)} disabled={renameBusy}>Cancel</button>
              <button className="btn primary" onClick={() => void saveRename()} disabled={renameBusy}>
                {renameBusy ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="confirm-overlay" onClick={() => !deleteBusy && setDeleteTarget(null)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Delete slide project?</div>
            <div className="confirm-text">“{deleteTarget.name}” and all of its slide files will be permanently deleted.</div>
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
