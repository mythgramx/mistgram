import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronRight,
  FileText,
  FolderUp,
  Globe,
  Loader2,
  Pencil,
  Plus,
  Search,
  Terminal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, formatBytes } from "../lib/api.ts";
import type { KnowledgeItem, KnowledgeItemKind, KnowledgeRecord, KnowledgeResponse } from "../lib/types.ts";

type Method = KnowledgeItemKind;

interface StagedItem {
  key: string;
  kind: Method;
  label: string;
  item: KnowledgeItem;
}

const METHOD_LABELS: Record<Method, string> = {
  upload: "File or folder",
  docs: "Web page",
  curl: "curl",
  text: "Text note",
};

const METHODS: { id: Method; label: string; icon: typeof Upload; hint: string }[] = [
  { id: "upload", label: "Upload", icon: Upload, hint: "Upload files or a folder, or point at an absolute path on this machine." },
  { id: "docs", label: "Docs", icon: Globe, hint: "Fetch a web page with the built-in scraper and store it as Markdown." },
  { id: "curl", label: "curl", icon: Terminal, hint: "Run a curl command and store its output." },
  { id: "text", label: "Plain text", icon: FileText, hint: "Write or paste a note." },
];

/** Longest shared directory of a set of absolute paths, as path segments. */
function commonSegments(paths: string[]): string[] {
  if (paths.length < 2) return [];
  const split = paths.map((path) => path.split("/"));
  const first = split[0];
  let length = 0;
  while (length < first.length && split.every((parts) => parts[length] === first[length])) length += 1;
  return first.slice(0, length);
}

function timeAgo(ts: number): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function KnowledgePage() {
  const navigate = useNavigate();
  const [data, setData] = useState<KnowledgeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [useWhen, setUseWhen] = useState("");
  const [method, setMethod] = useState<Method>("upload");
  const [staged, setStaged] = useState<StagedItem[]>([]);
  const [pathInput, setPathInput] = useState("");
  const [docsUrl, setDocsUrl] = useState("");
  const [curlCommand, setCurlCommand] = useState("");
  const [textName, setTextName] = useState("");
  const [textContent, setTextContent] = useState("");
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const [editTarget, setEditTarget] = useState<KnowledgeRecord | null>(null);
  const [editName, setEditName] = useState("");
  const [editUseWhen, setEditUseWhen] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<KnowledgeRecord | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [preview, setPreview] = useState<{ title: string; content: string } | null>(null);
  const [previewBusy, setPreviewBusy] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.knowledge());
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
    if (!createOpen && !editTarget && !deleteTarget && !preview) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (preview) setPreview(null);
      else if (createOpen && !saving) setCreateOpen(false);
      else if (editTarget && !editBusy) setEditTarget(null);
      else if (deleteTarget && !deleteBusy) setDeleteTarget(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [createOpen, editTarget, deleteTarget, preview, saving, editBusy, deleteBusy]);

  // `webkitdirectory` is not a React prop, so the folder input is marked up imperatively.
  useEffect(() => {
    if (!folderInput.current) return;
    folderInput.current.setAttribute("webkitdirectory", "");
    folderInput.current.setAttribute("directory", "");
  }, [createOpen]);

  const records = data?.knowledge ?? [];
  const filtered = useMemo(() => {
    const value = query.trim().toLowerCase();
    if (!value) return records;
    return records.filter(
      (record) =>
        record.name.toLowerCase().includes(value) ||
        record.useWhen.toLowerCase().includes(value) ||
        record.files.some((file) => file.name.toLowerCase().includes(value)),
    );
  }, [records, query]);

  const stage = (items: { kind: Method; label: string; item: KnowledgeItem }[]) => {
    setStaged((prev) => [
      ...prev,
      ...items.map((entry) => ({ ...entry, key: `${entry.kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` })),
    ]);
  };

  const resetForm = () => {
    setName("");
    setUseWhen("");
    setMethod("upload");
    setStaged([]);
    setPathInput("");
    setDocsUrl("");
    setCurlCommand("");
    setTextName("");
    setTextContent("");
    setFormError(null);
  };

  const closeCreate = () => {
    if (saving || uploading) return;
    setCreateOpen(false);
    resetForm();
  };

  const uploadFiles = async (list: FileList | null, folder: boolean) => {
    const files = list ? [...list] : [];
    if (!files.length) return;
    setUploading(true);
    setFormError(null);
    try {
      const res = await api.upload("knowledge", files);
      if (!res.attachments.length) throw new Error("No files were uploaded.");
      if (folder && res.attachments.length > 1) {
        const folderName = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath?.split("/")[0];
        const segments = commonSegments(res.attachments.map((attachment) => attachment.path));
        if (folderName && segments[segments.length - 1] === folderName) {
          const dir = segments.join("/");
          stage([{ kind: "upload", label: `${folderName}/ (${res.attachments.length} files)`, item: { kind: "upload", path: dir } }]);
          return;
        }
      }
      stage(
        res.attachments.map((attachment) => ({
          kind: "upload" as const,
          label: attachment.name,
          item: { kind: "upload" as const, path: attachment.path },
        })),
      );
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setUploading(false);
      if (filesInput.current) filesInput.current.value = "";
      if (folderInput.current) folderInput.current.value = "";
    }
  };

  const addPath = () => {
    const value = pathInput.trim();
    if (!value) return;
    if (!value.startsWith("/")) {
      setFormError("Enter an absolute path (starting with /).");
      return;
    }
    setFormError(null);
    stage([{ kind: "upload", label: value, item: { kind: "upload", path: value } }]);
    setPathInput("");
  };

  const addDocs = () => {
    const value = docsUrl.trim();
    if (!value) return;
    setFormError(null);
    stage([{ kind: "docs", label: value, item: { kind: "docs", url: value } }]);
    setDocsUrl("");
  };

  const addCurl = () => {
    const value = curlCommand.trim();
    if (!value) return;
    if (!/^curl(\s|$)/i.test(value)) {
      setFormError('The command must start with "curl".');
      return;
    }
    setFormError(null);
    stage([{ kind: "curl", label: value.length > 90 ? `${value.slice(0, 90)}…` : value, item: { kind: "curl", command: value } }]);
    setCurlCommand("");
  };

  const addText = () => {
    if (!textContent.trim()) {
      setFormError("Write or paste the text first.");
      return;
    }
    setFormError(null);
    stage([
      {
        kind: "text",
        label: textName.trim() || "Text note",
        item: { kind: "text", name: textName.trim() || undefined, content: textContent },
      },
    ]);
    setTextName("");
    setTextContent("");
  };

  const save = async () => {
    if (!name.trim()) return setFormError("Knowledge name is required.");
    if (!useWhen.trim()) return setFormError("“Use when” is required.");
    if (!staged.length) return setFormError("Add at least one file, page, curl output or text note.");
    setSaving(true);
    setFormError(null);
    try {
      const res = await api.createKnowledge({
        name: name.trim(),
        useWhen: useWhen.trim(),
        items: staged.map((entry) => entry.item),
      });
      setData(res);
      setNotice(`Created “${res.entry?.name ?? name.trim()}”.`);
      setCreateOpen(false);
      resetForm();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const openEdit = (record: KnowledgeRecord) => {
    setEditTarget(record);
    setEditName(record.name);
    setEditUseWhen(record.useWhen);
    setEditError(null);
  };

  const saveEdit = async () => {
    if (!editTarget) return;
    if (!editName.trim()) return setEditError("Knowledge name is required.");
    if (!editUseWhen.trim()) return setEditError("“Use when” is required.");
    setEditBusy(true);
    setEditError(null);
    try {
      const res = await api.updateKnowledge(editTarget.id, { name: editName.trim(), useWhen: editUseWhen.trim() });
      setData(res);
      setNotice(`Saved “${res.entry?.name ?? editName.trim()}”.`);
      setEditTarget(null);
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setEditBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      const res = await api.deleteKnowledge(deleteTarget.id);
      setData(res);
      setNotice(`Deleted “${deleteTarget.name}”.`);
      setDeleteTarget(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const openPreview = async (record: KnowledgeRecord, file: string, label: string) => {
    setPreviewBusy(file);
    setError(null);
    try {
      const res = await api.knowledgeFile(record.id, file);
      setPreview({ title: label, content: res.content });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPreviewBusy(null);
    }
  };

  const totalFiles = records.reduce((count, record) => count + record.files.length, 0);

  return (
    <div className="settings-page">
      <header className="settings-topbar">
        <button className="settings-back" onClick={() => navigate(-1)} title="Back">
          <ArrowLeft size={17} />
          <span>Back</span>
        </button>
        <div className="settings-heading">
          <h1>Knowledge</h1>
          <p>Curated reference material the agent can search while it works.</p>
        </div>
        <button className="btn primary" onClick={() => navigate(-1)}>
          Done
        </button>
      </header>

      <main className="settings-main">
        <div className="skills-inner">
          <div className="settings-page-head">
            <div>
              <h2>Knowledge base</h2>
              <p>
                Stored in <code>{data?.dir ?? ".mistgram/knowledge"}</code> and registered in{" "}
                <code>knowledge.json</code>. Each entry has a “use when” note so the agent knows when to apply it.
              </p>
            </div>
            <div className="skills-actions">
              <button className="btn primary" onClick={() => setCreateOpen(true)}>
                <Plus size={15} /> New knowledge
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
              <span>Entries</span>
              <strong>{data?.count ?? 0}</strong>
            </div>
            <div className="settings-summary-item">
              <span>Files</span>
              <strong>{totalFiles}</strong>
            </div>
            <div className="settings-summary-item wide">
              <span>Storage</span>
              <strong className="mono-ellipsis">{data?.dir ?? "—"}</strong>
            </div>
          </div>

          <div className="search">
            <Search size={16} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search knowledge…" />
            {query && (
              <button className="icon-btn" onClick={() => setQuery("")} title="Clear search">
                <X size={14} />
              </button>
            )}
          </div>

          {loading ? (
            <div className="loading-block">
              <span className="spinner" />
              <span>Loading knowledge…</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="skill-empty">
              <BookOpen size={28} />
              <strong>{records.length ? "No knowledge matches your search" : "No knowledge yet"}</strong>
              <span>
                {records.length
                  ? "Try a different name, use-when note or file."
                  : "Add files, a web page, curl output or a text note. The agent finds it with knowledge_search."}
              </span>
              {!records.length && (
                <button className="btn primary" onClick={() => setCreateOpen(true)}>
                  <Plus size={15} /> Create knowledge
                </button>
              )}
            </div>
          ) : (
            <div className="knowledge-list">
              {filtered.map((record) => {
                const open = expanded === record.id;
                return (
                  <article className="knowledge-card" key={record.id}>
                    <div className="knowledge-card-head">
                      <span className="knowledge-icon">
                        <BookOpen size={17} />
                      </span>
                      <div className="knowledge-card-title">
                        <span className="knowledge-name">{record.name}</span>
                        <span className="knowledge-badges">
                          <span className="badge">{record.files.length} files</span>
                          <span className="badge">{record.slug}</span>
                        </span>
                      </div>
                      <span className="knowledge-time">Updated {timeAgo(record.updatedAt)}</span>
                      <span className="knowledge-actions">
                        <button className="icon-btn" onClick={() => openEdit(record)} title="Edit name and use-when">
                          <Pencil size={15} />
                        </button>
                        <button className="icon-btn skill-delete" onClick={() => setDeleteTarget(record)} title="Delete knowledge">
                          <Trash2 size={15} />
                        </button>
                      </span>
                    </div>

                    <p className="knowledge-use">
                      <span>Use when</span> {record.useWhen}
                    </p>

                    <button
                      type="button"
                      className={`knowledge-files-toggle${open ? " open" : ""}`}
                      onClick={() => setExpanded(open ? null : record.id)}
                      aria-expanded={open}
                    >
                      <ChevronRight size={14} />
                      {open ? "Hide files" : `Show ${record.files.length} file${record.files.length === 1 ? "" : "s"}`}
                    </button>

                    {open && (
                      <div className="knowledge-files">
                        {record.files.map((file) => (
                          <div className="knowledge-file" key={file.file}>
                            <span className="knowledge-file-kind">{file.kind}</span>
                            <span className="knowledge-file-name" title={file.file}>
                              {file.name}
                            </span>
                            <span className="knowledge-file-size">{formatBytes(file.size)}</span>
                            <button
                              className="btn tiny"
                              onClick={() => void openPreview(record, file.file, file.name)}
                              disabled={previewBusy === file.file}
                            >
                              {previewBusy === file.file ? <Loader2 size={12} className="spin" /> : null} View
                            </button>
                          </div>
                        ))}
                        {record.files.length === 0 && <div className="knowledge-file empty">No files stored.</div>}
                        <div className="knowledge-path" title={record.dir}>
                          {record.dir}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </main>

      {createOpen && (
        <div className="confirm-overlay" onClick={closeCreate}>
          <div
            className="confirm-dialog knowledge-dialog"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="New knowledge"
          >
            <div className="details-head">
              <div>
                <div className="confirm-title">New knowledge</div>
                <div className="details-subtitle">
                  Name it, describe when it applies, then add files with any of the four methods.
                </div>
              </div>
              <button className="icon-btn" onClick={closeCreate} disabled={saving} title="Close" aria-label="Close">
                <X size={16} />
              </button>
            </div>

            <div className="knowledge-dialog-body">
              <div className="settings-form-grid">
                <div className="field">
                  <label>Name</label>
                  <input
                    autoFocus
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="API style guide"
                    maxLength={120}
                    disabled={saving}
                  />
                </div>
                <div className="field">
                  <label>Use when</label>
                  <input
                    value={useWhen}
                    onChange={(event) => setUseWhen(event.target.value)}
                    placeholder="Writing or reviewing HTTP handlers"
                    maxLength={500}
                    disabled={saving}
                  />
                </div>
              </div>
              <div className="hint">
                The name must be unique. Files are stored in <code>.mistgram/knowledge/&lt;name&gt;/files</code> and
                registered in <code>knowledge.json</code>.
              </div>

              <div className="knowledge-methods" role="tablist" aria-label="Knowledge source">
                {METHODS.map((entry) => {
                  const Icon = entry.icon;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      role="tab"
                      aria-selected={method === entry.id}
                      className={`knowledge-method${method === entry.id ? " active" : ""}`}
                      onClick={() => {
                        setMethod(entry.id);
                        setFormError(null);
                      }}
                      disabled={saving}
                    >
                      <Icon size={15} />
                      {entry.label}
                    </button>
                  );
                })}
              </div>
              <div className="hint">{METHODS.find((entry) => entry.id === method)?.hint}</div>

              {method === "upload" && (
                <div className="knowledge-method-body">
                  <div className="knowledge-upload-row">
                    <input
                      ref={filesInput}
                      type="file"
                      multiple
                      hidden
                      onChange={(event) => void uploadFiles(event.target.files, false)}
                    />
                    <input
                      ref={folderInput}
                      type="file"
                      hidden
                      onChange={(event) => void uploadFiles(event.target.files, true)}
                    />
                    <button className="btn" onClick={() => filesInput.current?.click()} disabled={uploading || saving}>
                      {uploading ? <Loader2 size={14} className="spin" /> : <Upload size={14} />} Upload files
                    </button>
                    <button className="btn" onClick={() => folderInput.current?.click()} disabled={uploading || saving}>
                      <FolderUp size={14} /> Upload folder
                    </button>
                  </div>
                  <div className="knowledge-path-row">
                    <div className="field">
                      <label>Absolute path</label>
                      <input
                        value={pathInput}
                        onChange={(event) => setPathInput(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            addPath();
                          }
                        }}
                        placeholder="/Users/you/docs/style-guide.md"
                        spellCheck={false}
                        disabled={uploading || saving}
                      />
                    </div>
                    <button className="btn" onClick={addPath} disabled={uploading || saving || !pathInput.trim()}>
                      <Plus size={14} /> Add path
                    </button>
                  </div>
                </div>
              )}

              {method === "docs" && (
                <div className="knowledge-method-body">
                  <div className="knowledge-path-row">
                    <div className="field">
                      <label>Page URL</label>
                      <input
                        value={docsUrl}
                        onChange={(event) => setDocsUrl(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            addDocs();
                          }
                        }}
                        placeholder="https://example.com/guide"
                        spellCheck={false}
                        disabled={saving}
                      />
                    </div>
                    <button className="btn" onClick={addDocs} disabled={saving || !docsUrl.trim()}>
                      <Plus size={14} /> Add page
                    </button>
                  </div>
                  <div className="hint">The page is fetched with the built-in scraper and saved as Markdown.</div>
                </div>
              )}

              {method === "curl" && (
                <div className="knowledge-method-body">
                  <div className="field">
                    <label>curl command</label>
                    <textarea
                      className="knowledge-command"
                      value={curlCommand}
                      onChange={(event) => setCurlCommand(event.target.value)}
                      placeholder="curl -s https://api.example.com/openapi.json"
                      spellCheck={false}
                      rows={3}
                      disabled={saving}
                    />
                  </div>
                  <div className="knowledge-method-actions">
                    <button className="btn" onClick={addCurl} disabled={saving || !curlCommand.trim()}>
                      <Plus size={14} /> Run and add output
                    </button>
                  </div>
                  <div className="hint">
                    The command runs on this machine when you save, with a 60 second timeout. Only commands starting
                    with <code>curl</code> are accepted.
                  </div>
                </div>
              )}

              {method === "text" && (
                <div className="knowledge-method-body">
                  <div className="field">
                    <label>File name (optional)</label>
                    <input
                      value={textName}
                      onChange={(event) => setTextName(event.target.value)}
                      placeholder="style-notes.md"
                      disabled={saving}
                    />
                  </div>
                  <div className="field">
                    <label>Text</label>
                    <textarea
                      className="skill-textarea knowledge-text"
                      value={textContent}
                      onChange={(event) => setTextContent(event.target.value)}
                      placeholder="Handlers return RFC 9457 problem details…"
                      spellCheck={false}
                      disabled={saving}
                    />
                  </div>
                  <div className="knowledge-method-actions">
                    <button className="btn" onClick={addText} disabled={saving || !textContent.trim()}>
                      <Plus size={14} /> Add text
                    </button>
                  </div>
                </div>
              )}

              <div className="knowledge-staged">
                <div className="knowledge-staged-head">
                  <span className="subhead">Files to save</span>
                  <span className="knowledge-muted">{staged.length} added</span>
                </div>
                {staged.length === 0 ? (
                  <div className="knowledge-staged-empty">
                    Nothing added yet. Use any method above — you can combine all four in one entry.
                  </div>
                ) : (
                  staged.map((entry) => (
                    <div className="knowledge-staged-item" key={entry.key}>
                      <span className="knowledge-file-kind">{METHOD_LABELS[entry.kind]}</span>
                      <span className="knowledge-staged-label" title={entry.label}>
                        {entry.label}
                      </span>
                      <button
                        className="icon-btn"
                        title="Remove"
                        onClick={() => setStaged((prev) => prev.filter((item) => item.key !== entry.key))}
                        disabled={saving}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  ))
                )}
              </div>

              {formError && <div className="error-box">{formError}</div>}
            </div>

            <div className="details-actions">
              <button className="btn" onClick={closeCreate} disabled={saving || uploading}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void save()} disabled={saving || uploading}>
                {saving ? <Loader2 size={14} className="spin" /> : null} {saving ? "Saving…" : "Save knowledge"}
              </button>
            </div>
          </div>
        </div>
      )}

      {editTarget && (
        <div className="confirm-overlay" onClick={() => !editBusy && setEditTarget(null)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Edit knowledge</div>
            <div className="field">
              <label>Name</label>
              <input value={editName} onChange={(event) => setEditName(event.target.value)} disabled={editBusy} />
            </div>
            <div className="field">
              <label>Use when</label>
              <input value={editUseWhen} onChange={(event) => setEditUseWhen(event.target.value)} disabled={editBusy} />
            </div>
            <div className="hint">Renaming moves the folder and keeps every stored file.</div>
            {editError && <div className="error-box">{editError}</div>}
            <div className="confirm-actions">
              <button className="btn" onClick={() => setEditTarget(null)} disabled={editBusy}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void saveEdit()} disabled={editBusy}>
                {editBusy ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="confirm-overlay" onClick={() => !deleteBusy && setDeleteTarget(null)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Delete knowledge?</div>
            <div className="confirm-text">
              “{deleteTarget.name}” and all {deleteTarget.files.length} stored file
              {deleteTarget.files.length === 1 ? "" : "s"} will be permanently deleted.
            </div>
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

      {preview && (
        <div className="confirm-overlay" onClick={() => setPreview(null)}>
          <div className="confirm-dialog knowledge-preview-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="asset-dialog-head">
              <div>
                <div className="confirm-title">{preview.title}</div>
                <div className="confirm-text">Stored knowledge file</div>
              </div>
              <button className="icon-btn" onClick={() => setPreview(null)} title="Close">
                <X size={15} />
              </button>
            </div>
            <pre className="knowledge-preview">{preview.content}</pre>
          </div>
        </div>
      )}
    </div>
  );
}
