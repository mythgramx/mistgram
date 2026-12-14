import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, File, Folder, Loader2, RefreshCw, X } from "lucide-react";
import { api, formatBytes } from "../lib/api.ts";
import type { WorkspaceFile } from "../lib/types.ts";

interface Props {
  root: string;
}

function TreeRow({
  root,
  path,
  name,
  type,
  size,
  depth,
  onOpenFile,
}: {
  root: string;
  path: string;
  name: string;
  type: "file" | "directory";
  size: number;
  depth: number;
  onOpenFile: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [children, setChildren] = useState<{ name: string; path: string; type: "file" | "directory"; size: number }[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = async () => {
    if (type === "file") {
      onOpenFile(path);
      return;
    }
    const next = !open;
    setOpen(next);
    if (!next || children) return;
    setLoading(true);
    try {
      const listing = await api.workspaceList(path, root);
      setChildren(listing.entries);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="tree-branch">
      <button
        type="button"
        className={`tree-row${type === "directory" ? " dir" : ""}`}
        style={{ paddingLeft: 8 + depth * 13 }}
        onClick={() => void toggle()}
        title={path}
      >
        <span className="tree-caret" aria-hidden="true">
          {type === "directory" ? open ? <ChevronDown size={13} /> : <ChevronRight size={13} /> : null}
        </span>
        {type === "directory" ? <Folder size={14} className="tree-icon" /> : <File size={14} className="tree-icon" />}
        <span className="tree-name">{name}</span>
        {type === "file" && <span className="tree-size">{formatBytes(size)}</span>}
        {loading && <Loader2 size={12} className="spin" />}
      </button>
      {error && <div className="tree-error">{error}</div>}
      {open && children?.map((child) => (
        <TreeRow
          key={child.path}
          root={root}
          path={child.path}
          name={child.name}
          type={child.type}
          size={child.size}
          depth={depth + 1}
          onOpenFile={onOpenFile}
        />
      ))}
    </div>
  );
}

export function FileBrowser({ root }: Props) {
  const [entries, setEntries] = useState<{ name: string; path: string; type: "file" | "directory"; size: number }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<WorkspaceFile | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setFile(null);
    api
      .workspaceList(root, root)
      .then((listing) => !cancelled && setEntries(listing.entries))
      .catch((err) => !cancelled && setError((err as Error).message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [root, reloadKey]);

  const openFile = async (path: string) => {
    setFileLoading(true);
    setError(null);
    try {
      setFile(await api.workspaceFile(path, root));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setFileLoading(false);
    }
  };

  return (
    <div className="file-browser">
      <div className="panel-toolbar">
        <span className="panel-toolbar-label" title={root}>{root}</span>
        <button className="icon-btn" onClick={() => setReloadKey((value) => value + 1)} title="Refresh files">
          <RefreshCw size={14} />
        </button>
      </div>
      {loading ? (
        <div className="asset-loading"><Loader2 size={16} className="spin" /> Loading files…</div>
      ) : (
        <div className="file-tree">
          {entries.length === 0 && <div className="asset-empty">This folder is empty.</div>}
          {entries.map((entry) => (
            <TreeRow
              key={entry.path}
              root={root}
              path={entry.path}
              name={entry.name}
              type={entry.type}
              size={entry.size}
              depth={0}
              onOpenFile={(path) => void openFile(path)}
            />
          ))}
        </div>
      )}
      {error && <div className="error-box asset-error">{error}</div>}

      {(file || fileLoading) && (
        <div className="file-viewer">
          <div className="panel-toolbar">
            <span className="panel-toolbar-label" title={file?.path}>{file?.name ?? "Loading…"}</span>
            {file && <span className="tree-size">{formatBytes(file.size)}</span>}
            <button className="icon-btn" onClick={() => setFile(null)} title="Close file">
              <X size={14} />
            </button>
          </div>
          {fileLoading ? (
            <div className="asset-loading"><Loader2 size={16} className="spin" /> Loading file…</div>
          ) : file?.binary ? (
            <div className="asset-empty">Binary file — download it to inspect.</div>
          ) : (
            <pre className="file-content">{file?.content}</pre>
          )}
        </div>
      )}
    </div>
  );
}
