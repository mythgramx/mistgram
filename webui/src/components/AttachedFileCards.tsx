import { Download, Eye } from "lucide-react";
import { attachedFileUrl, formatBytes } from "../lib/api.ts";
import type { AttachedFile } from "../lib/types.ts";
import { AttachedFileIcon } from "./AttachedFileIcon.tsx";

export function AttachedFileCards({
  files,
  sessionId,
  onOpen,
}: {
  files: AttachedFile[];
  sessionId?: string;
  onOpen: (fileId: string) => void;
}) {
  if (!files.length) return null;
  return (
    <div className="attached-cards" aria-label="Attached files">
      {files.map((file) => (
        <article className="attached-card" key={file.id}>
          <span className="attached-card-icon" aria-hidden="true">
            <AttachedFileIcon name={file.name} size={18} />
          </span>
          <span className="attached-card-copy">
            <span className="attached-card-name" title={file.path}>
              {file.name}
            </span>
            <span className="attached-card-meta">{formatBytes(file.size)}</span>
          </span>
          <span className="attached-card-actions">
            <button
              type="button"
              className="attached-card-action"
              onClick={() => onOpen(file.id)}
              title={`Preview ${file.name}`}
            >
              <Eye size={14} />
              <span>Preview</span>
            </button>
            <a
              className="attached-card-action"
              href={attachedFileUrl(sessionId ?? file.sessionId, file.id, "download")}
              title={`Download ${file.name}`}
            >
              <Download size={14} />
              <span>Download</span>
            </a>
          </span>
        </article>
      ))}
    </div>
  );
}
