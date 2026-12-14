import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Loader2, X } from "lucide-react";
import type { SlideDownloadFormat, SlideProject } from "../lib/types.ts";
import type { ExportProgress } from "../lib/slidesExport.ts";

const SLIDE_WIDTH = 1280;
const SLIDE_HEIGHT = 720;

export function SlideFrame({ project, index, compact = false }: { project: SlideProject; index: number; compact?: boolean }) {
  const slide = project.slides[index];
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(1);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const measure = () => {
      const width = wrap.clientWidth;
      if (width > 0) setScale(width / SLIDE_WIDTH);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);

  if (!slide) return null;
  return (
    <div className="slide-frame-wrap" ref={wrapRef}>
      <iframe
        className={`slide-frame${compact ? " compact" : ""}`}
        title={`${project.name} slide ${slide.number}`}
        style={{
          width: SLIDE_WIDTH,
          height: SLIDE_HEIGHT,
          transform: `scale(${scale})`,
        }}
        src={`/api/slides/${encodeURIComponent(project.id)}/${encodeURIComponent(slide.id)}/raw`}
        sandbox="allow-scripts allow-forms allow-modals allow-popups"
        scrolling="no"
      />
    </div>
  );
}

export function DownloadSlidesDialog({ project, onClose }: { project: SlideProject; onClose: () => void }) {
  const [format, setFormat] = useState<SlideDownloadFormat>("pptx");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<ExportProgress | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const { exportSlidesZip } = await import("../lib/slidesExport.ts");
      await exportSlidesZip(project, format, setProgress);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const options: { value: SlideDownloadFormat; label: string; hint: string }[] = [
    { value: "pptx", label: "PowerPoint", hint: "One .pptx with every slide, zipped" },
    { value: "png", label: "PNG images", hint: "One image per slide, zipped" },
    { value: "jpg", label: "JPG images", hint: "One image per slide, zipped" },
  ];

  return (
    <div className="confirm-overlay" onClick={() => !busy && onClose()}>
      <div className="confirm-dialog asset-dialog" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
        <div className="asset-dialog-head">
          <div>
            <div className="confirm-title">Download slides</div>
            <div className="confirm-text">{project.name} · {project.slides.length} slides</div>
          </div>
          <button className="icon-btn" onClick={onClose} disabled={busy} title="Close">
            <X size={15} />
          </button>
        </div>

        <div className="format-options">
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`format-option${format === option.value ? " active" : ""}`}
              onClick={() => setFormat(option.value)}
              disabled={busy}
            >
              <span className="format-option-label">{option.label}</span>
              <span className="format-option-hint">{option.hint}</span>
            </button>
          ))}
        </div>

        {progress && (
          <div className="asset-progress">
            <span className="asset-progress-bar" style={{ width: `${(progress.current / progress.total) * 100}%` }} />
            <span className="asset-progress-label">{progress.label}…</span>
          </div>
        )}
        {error && <div className="error-box">{error}</div>}

        <div className="confirm-actions">
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void run()} disabled={busy}>
            {busy ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
            {busy ? "Preparing…" : "Download zip"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function SlideViewer({
  project,
  compact = false,
  presenting = false,
  onClose,
}: {
  project: SlideProject;
  compact?: boolean;
  presenting?: boolean;
  onClose?: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const total = project.slides.length;
  const current = useMemo(() => Math.min(index, Math.max(0, total - 1)), [index, total]);

  useEffect(() => {
    setIndex(0);
  }, [project.id]);

  useEffect(() => {
    if (!onClose) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !downloadOpen) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [downloadOpen, onClose]);

  if (!total) {
    return <div className="asset-empty">This project has no slides.</div>;
  }

  return (
    <div className={`slide-viewer${compact ? " compact" : ""}${presenting ? " presenting" : ""}`}>
      <div className="slide-viewer-head">
        {onClose && (
          <button className="icon-btn" onClick={onClose} title="Back to slide projects" aria-label="Back to slide projects">
            <ArrowLeft size={16} />
          </button>
        )}
        <span className="slide-viewer-title">{project.name}</span>
        <span className="asset-badge">{total} slides</span>
        <span className="slide-viewer-spacer" />
        <button className="asset-action" onClick={() => setDownloadOpen(true)} title="Download slides">
          <Download size={14} /> Download
        </button>
      </div>
      <div className="slide-stage">
        <SlideFrame project={project} index={current} compact={compact} />
      </div>
      <div className="slide-controls">
        <button className="icon-btn" onClick={() => setIndex((value) => Math.max(0, value - 1))} disabled={current === 0} title="Previous slide">
          <ChevronLeft size={16} />
        </button>
        <span className="slide-counter">{current + 1} / {total}</span>
        <button className="icon-btn" onClick={() => setIndex((value) => Math.min(total - 1, value + 1))} disabled={current >= total - 1} title="Next slide">
          <ChevronRight size={16} />
        </button>
      </div>
      {downloadOpen && <DownloadSlidesDialog project={project} onClose={() => setDownloadOpen(false)} />}
    </div>
  );
}
