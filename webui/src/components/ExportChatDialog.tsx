import { useEffect } from "react";
import { FileCode2, FileText, X } from "lucide-react";

interface Props {
  open: boolean;
  onClose: () => void;
  onMarkdown: () => void;
  onHtml: () => void;
}

export function ExportChatDialog({ open, onClose, onMarkdown, onHtml }: Props) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="confirm-overlay" onClick={onClose}>
      <div className="confirm-dialog export-dialog" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="Export chat">
        <div className="details-head">
          <div>
            <div className="confirm-title">Export chat</div>
            <div className="details-subtitle">Download this conversation as a readable file.</div>
          </div>
          <button className="icon-btn" onClick={onClose} title="Close" aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="export-options">
          <button
            className="export-option"
            onClick={() => {
              onMarkdown();
              onClose();
            }}
          >
            <span className="export-option-icon"><FileText size={20} /></span>
            <span>
              <strong>Markdown</strong>
              <span>Plain text with headings, code blocks and tool output.</span>
            </span>
          </button>
          <button
            className="export-option"
            onClick={() => {
              onHtml();
              onClose();
            }}
          >
            <span className="export-option-icon"><FileCode2 size={20} /></span>
            <span>
              <strong>HTML</strong>
              <span>Standalone page that opens in any browser and prints cleanly.</span>
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
