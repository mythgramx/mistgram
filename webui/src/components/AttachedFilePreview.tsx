import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Download, FileArchive, FileText, Loader2, Presentation, Table2 } from "lucide-react";
import { api, attachedFileUrl, formatBytes } from "../lib/api.ts";
import type { AttachedFile, AttachedPreview, AttachedSheet } from "../lib/types.ts";
import { Markdown } from "./Markdown.tsx";
import { AttachedFileIcon } from "./AttachedFileIcon.tsx";

function parseCsv(text: string, delimiter = ",", maxRows = 500, maxCols = 60): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (rows.length >= maxRows) break;
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (rows.length < maxRows && (field || row.length)) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((value) => value.slice(0, maxCols));
}

function DataTable({ rows }: { rows: string[][] }) {
  if (!rows.length) return <div className="asset-empty">No rows.</div>;
  const [head, ...body] = rows;
  return (
    <div className="attached-table-wrap">
      <table className="attached-table">
        <thead>
          <tr>
            {head.map((cell, index) => (
              <th key={index}>{cell || " "}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {head.map((_, cellIndex) => (
                <td key={cellIndex}>{row[cellIndex] ?? ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SheetTable({ sheets }: { sheets: AttachedSheet[] }) {
  const [active, setActive] = useState(0);
  const sheet = sheets[Math.min(active, sheets.length - 1)];
  if (!sheet) return <div className="asset-empty">No sheets.</div>;
  return (
    <div className="attached-sheets">
      {sheets.length > 1 && (
        <div className="attached-sheet-tabs">
          {sheets.map((value, index) => (
            <button
              key={`${value.name}-${index}`}
              type="button"
              className={`attached-sheet-tab${index === active ? " active" : ""}`}
              onClick={() => setActive(index)}
            >
              {value.name}
            </button>
          ))}
        </div>
      )}
      <DataTable rows={sheet.rows} />
    </div>
  );
}

export function AttachedFilePreview({
  file,
  onBack,
  className = "",
}: {
  file: AttachedFile;
  onBack?: () => void;
  className?: string;
}) {
  const [preview, setPreview] = useState<AttachedPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [raw, setRaw] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setRaw(false);
    api
      .attachedPreview(file.sessionId, file.id)
      .then((value) => !cancelled && setPreview(value))
      .catch((err) => !cancelled && setError((err as Error).message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [file.id, file.sessionId]);

  const rawUrl = attachedFileUrl(file.sessionId, file.id, "raw");
  const downloadUrl = attachedFileUrl(file.sessionId, file.id, "download");
  const csvRows = useMemo(() => {
    if (preview?.kind !== "csv" || !preview.content) return [];
    const delimiter = file.name.toLowerCase().endsWith(".tsv") ? "\t" : ",";
    return parseCsv(preview.content, delimiter);
  }, [preview?.kind, preview?.content, file.name]);

  const codeText = useMemo(() => {
    if (preview?.kind !== "code" || !preview.content) return "";
    const fence = preview.content.includes("~~~") ? "```" : "~~~";
    return `${fence}${preview.language ?? ""}\n${preview.content}\n${fence}`;
  }, [preview?.kind, preview?.content, preview?.language]);

  const body = (() => {
    if (loading) {
      return (
        <div className="asset-loading">
          <Loader2 size={16} className="spin" /> Loading preview…
        </div>
      );
    }
    if (error) return <div className="error-box asset-error">{error}</div>;
    if (!preview) return null;
    if (raw && preview.raw) return <pre className="attached-raw">{preview.content ?? ""}</pre>;

    switch (preview.kind) {
      case "image":
        return <img className="attached-image" src={rawUrl} alt={file.name} />;
      case "video":
        return <video className="attached-video" src={rawUrl} controls />;
      case "audio":
        return <audio className="attached-audio" src={rawUrl} controls />;
      case "pdf":
        return <iframe className="attached-frame" src={rawUrl} title={file.name} />;
      case "html":
        return (
          <iframe
            className="attached-frame"
            src={rawUrl}
            title={file.name}
            sandbox="allow-scripts allow-forms allow-popups allow-modals"
          />
        );
      case "markdown":
        return (
          <div className="attached-doc">
            <Markdown text={preview.content ?? ""} />
          </div>
        );
      case "csv":
        return <DataTable rows={csvRows} />;
      case "excel":
        return <SheetTable sheets={preview.sheets ?? []} />;
      case "code":
        return (
          <div className="attached-doc">
            <Markdown text={codeText} />
          </div>
        );
      case "text":
        return <pre className="attached-text">{preview.content ?? ""}</pre>;
      case "zip":
        return (
          <div className="attached-archive">
            {(preview.entries ?? []).length === 0 ? (
              <div className="asset-empty">The archive is empty.</div>
            ) : (
              preview.entries!.map((entry) => (
                <div className="attached-archive-row" key={entry.name}>
                  {entry.directory ? <FileArchive size={14} /> : <FileText size={14} />}
                  <span className="attached-archive-name">{entry.name}</span>
                  <span className="attached-archive-size">{entry.directory ? "" : formatBytes(entry.size)}</span>
                </div>
              ))
            )}
          </div>
        );
      case "pptx":
        return (
          <div className="attached-slides">
            {(preview.slides ?? []).length === 0 ? (
              <div className="asset-empty">No slides found.</div>
            ) : (
              preview.slides!.map((slide) => (
                <article className="attached-slide" key={slide.number}>
                  <div className="attached-slide-head">
                    <Presentation size={14} /> Slide {slide.number}
                  </div>
                  {slide.texts.length ? (
                    <ul>
                      {slide.texts.map((text, index) => (
                        <li key={index}>{text}</li>
                      ))}
                    </ul>
                  ) : (
                    <div className="asset-muted">No text on this slide.</div>
                  )}
                </article>
              ))
            )}
          </div>
        );
      default:
        return (
          <div className="attached-unsupported">
            <Table2 size={22} />
            <strong>Preview unavailable</strong>
            <span>{preview.note ?? "Download the file to open it locally."}</span>
          </div>
        );
    }
  })();

  return (
    <div className={`attached-preview ${className}`.trim()}>
      <div className="attached-preview-head">
        {onBack && (
          <button className="asset-action" onClick={onBack} title="Back to attached files" aria-label="Back to attached files">
            <ArrowLeft size={14} />
            <span>Back</span>
          </button>
        )}
        <span className="attached-preview-icon" aria-hidden="true">
          <AttachedFileIcon name={file.name} size={15} />
        </span>
        <span className="attached-preview-title" title={file.path}>
          {file.name}
        </span>
        <span className="attached-preview-meta">{formatBytes(file.size)}</span>
        {preview?.raw && (
          <button
            type="button"
            className={`asset-action${raw ? " active" : ""}`}
            onClick={() => setRaw((value) => !value)}
            title={raw ? "Show rendered content" : "Show raw content"}
          >
            {raw ? "Rendered" : "Raw"}
          </button>
        )}
        <a className="asset-action" href={downloadUrl} title="Download file">
          <Download size={14} />
          <span>Download</span>
        </a>
      </div>
      {preview?.note && !loading && <div className="attached-note">{preview.note}</div>}
      <div className="attached-preview-body">{body}</div>
    </div>
  );
}
