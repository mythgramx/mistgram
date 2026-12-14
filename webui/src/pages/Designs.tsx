import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Check,
  Download,
  Maximize2,
  Palette,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api.ts";
import { connectGlobal } from "../lib/ws.ts";
import type { Design, DesignsResponse } from "../lib/types.ts";
import { DesignFrame, DesignPreview } from "../components/DesignPreview.tsx";

export function DesignsPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<DesignsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [viewing, setViewing] = useState<Design | null>(null);
  const [renameTarget, setRenameTarget] = useState<Design | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Design | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    api
      .designs()
      .then(setData)
      .catch((err) => setError((err as Error).message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);
  useEffect(
    () =>
      connectGlobal((event) => {
        if (event.type === "assets" && event.asset === "designs") load();
      }),
    [load],
  );

  const designs = data?.designs ?? [];
  const filtered = useMemo(() => {
    const value = query.trim().toLowerCase();
    if (!value) return designs;
    return designs.filter(
      (design) => design.name.toLowerCase().includes(value) || design.description.toLowerCase().includes(value),
    );
  }, [designs, query]);

  const saveRename = async () => {
    if (!renameTarget) return;
    setRenameBusy(true);
    try {
      await api.updateDesign(renameTarget.id, { name: renameValue });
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
      await api.deleteDesign(deleteTarget.id);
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
          <h1>Design</h1>
          <p>HTML designs and UI mockups presented by the agent.</p>
        </div>
        <button className="btn primary" onClick={() => navigate(-1)}>Done</button>
      </header>

      <main className="settings-main">
        <div className="skills-inner">
          <div className="settings-page-head">
            <div>
              <h2>Designs</h2>
              <p>
                Stored in <code>.mistgram/designs</code> and registered in <code>designs.json</code>. Preview at
                desktop, tablet, mobile or a custom width, then download the HTML.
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
              <span>Designs</span>
              <strong>{data?.count ?? 0}</strong>
            </div>
            <div className="settings-summary-item wide">
              <span>Storage</span>
              <strong className="mono-ellipsis">{data?.designsDir ?? "—"}</strong>
            </div>
          </div>

          <div className="search">
            <Search size={16} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search designs…" />
            {query && (
              <button className="icon-btn" onClick={() => setQuery("")} title="Clear search"><X size={14} /></button>
            )}
          </div>

          {loading ? (
            <div className="loading-block"><span className="spinner" /> Loading designs…</div>
          ) : filtered.length === 0 ? (
            <div className="skill-empty">
              <Palette size={28} />
              <strong>{designs.length ? "No designs match your search" : "No designs yet"}</strong>
              <span>
                {designs.length
                  ? "Try a different name."
                  : "Ask the agent to create an HTML mockup and call present_design. The design appears here automatically."}
              </span>
            </div>
          ) : (
            <div className="asset-grid">
              {filtered.map((design) => (
                <article className="asset-card design-card" key={design.id}>
                  <button type="button" className="design-card-preview" onClick={() => setViewing(design)} title="Preview design">
                    <DesignFrame designId={design.id} />
                    <span className="slide-card-overlay"><Maximize2 size={16} /> Preview</span>
                  </button>
                  <div className="asset-card-meta">
                    <div className="asset-card-title" title={design.name}>{design.name}</div>
                    {design.description && <p className="asset-card-desc">{design.description}</p>}
                    <div className="asset-card-foot">
                      <span className="asset-badge">design</span>
                      <span className="asset-muted">{new Date(design.updatedAt).toLocaleDateString()}</span>
                      <span className="asset-card-actions">
                        <a className="icon-btn" href={`/api/designs/${encodeURIComponent(design.id)}/download`} title="Download HTML">
                          <Download size={14} />
                        </a>
                        <button
                          className="icon-btn"
                          onClick={() => {
                            setRenameTarget(design);
                            setRenameValue(design.name);
                          }}
                          title="Rename design"
                        >
                          <Pencil size={14} />
                        </button>
                        <button className="icon-btn skill-delete" onClick={() => setDeleteTarget(design)} title="Delete design">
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
          <div className="confirm-dialog asset-dialog wide" onClick={(event) => event.stopPropagation()}>
            <div className="asset-dialog-head">
              <div>
                <div className="confirm-title">{viewing.name}</div>
                <div className="confirm-text">Switch layout to test responsive behaviour.</div>
              </div>
              <button className="icon-btn" onClick={() => setViewing(null)} title="Close"><X size={15} /></button>
            </div>
            <DesignPreview designId={viewing.id} />
          </div>
        </div>
      )}

      {renameTarget && (
        <div className="confirm-overlay" onClick={() => !renameBusy && setRenameTarget(null)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Rename design</div>
            <div className="field">
              <label>Design name</label>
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
            <div className="confirm-title">Delete design?</div>
            <div className="confirm-text">“{deleteTarget.name}” and its stored HTML file will be permanently deleted.</div>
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
