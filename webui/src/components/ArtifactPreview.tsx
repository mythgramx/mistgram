import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlignLeft,
  ArrowLeft,
  BookOpen,
  Braces,
  Code2,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Globe,
  Loader2,
  Monitor,
  Palette,
  Presentation,
  Smartphone,
  Table2,
  Tablet,
} from "lucide-react";
import { api } from "../lib/api.ts";
import type { Artifact, ArtifactType } from "../lib/types.ts";
import { Markdown } from "./Markdown.tsx";
import { designViewport, type DesignLayout } from "./DesignPreview.tsx";

interface Props {
  artifactId: string;
  initial?: Artifact | null;
  compact?: boolean;
  thumbnail?: boolean;
  className?: string;
  full?: boolean;
  onClose?: () => void;
}

const LANGUAGE: Record<string, string> = {
  js: "javascript",
  jsx: "javascript",
  ts: "typescript",
  tsx: "typescript",
  py: "python",
  rb: "ruby",
  go: "go",
  rs: "rust",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  css: "css",
  scss: "css",
  html: "html",
  xml: "xml",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  sql: "sql",
  md: "markdown",
  json: "json",
};

const TYPE_ICONS: Record<ArtifactType, typeof FileText> = {
  markdown: FileText,
  code_file: Code2,
  text: AlignLeft,
  html: Globe,
  csv: Table2,
  json: Braces,
  docs: BookOpen,
  design: Palette,
  slides: Presentation,
};

export function ArtifactTypeIcon({ type, size = 14 }: { type: ArtifactType; size?: number }) {
  const Icon = TYPE_ICONS[type] ?? FileText;
  return <Icon size={size} />;
}

function extension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot >= 0 ? filename.slice(dot + 1).toLowerCase() : "";
}

function parseCsv(text: string, delimiter = ",", maxRows = 300, maxCols = 40): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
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

function detectDelimiter(text: string, filename: string): string {
  if (filename.toLowerCase().endsWith(".tsv")) return "\t";
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const candidates = [",", "\t", ";"];
  let best = ",";
  let bestCount = 0;
  for (const candidate of candidates) {
    const count = firstLine.split(candidate).length - 1;
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Renders a stored artifact at a fixed viewport and scales the whole iframe down to fit,
 * mirroring the design canvas so desktop layouts survive in the narrow side panel.
 */
function ScaledArtifactFrame({
  src,
  viewportWidth,
  viewportHeight,
}: {
  src: string;
  viewportWidth: number;
  viewportHeight: number;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(0);

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (!width || !height) return;
      setScale(Math.min(width / viewportWidth, height / viewportHeight));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [viewportWidth, viewportHeight]);

  return (
    <div className="design-frame-fit" ref={host}>
      <iframe
        className="design-frame-scaled"
        title="Artifact preview"
        sandbox="allow-scripts allow-forms allow-modals allow-popups"
        scrolling="auto"
        src={src}
        style={{
          width: viewportWidth,
          height: viewportHeight,
          opacity: scale ? 1 : 0,
          transform: `translate(-50%, -50%) scale(${scale || 0.001})`,
        }}
      />
    </div>
  );
}

function ArtifactDesignView({ artifactId }: { artifactId: string }) {
  const [layout, setLayout] = useState<DesignLayout>("desktop");
  const [customWidth, setCustomWidth] = useState(1100);
  const viewport = designViewport(layout, customWidth);
  const layouts: { value: DesignLayout; label: string; icon: typeof Monitor }[] = [
    { value: "desktop", label: "Desktop", icon: Monitor },
    { value: "tablet", label: "Tablet", icon: Tablet },
    { value: "mobile", label: "Mobile", icon: Smartphone },
    { value: "custom", label: "Custom", icon: Monitor },
  ];

  return (
    <div className="artifact-design-view">
      <div className="design-layout-bar" role="group" aria-label="Preview layout">
        {layouts.map((option) => {
          const Icon = option.icon;
          return (
            <button
              key={option.value}
              type="button"
              className={`design-layout-btn${layout === option.value ? " active" : ""}`}
              onClick={() => setLayout(option.value)}
              title={`${option.label} layout`}
            >
              <Icon size={14} />
              <span>{option.label}</span>
            </button>
          );
        })}
        <span className="design-viewport-size">{viewport.width} × {viewport.height}</span>
        {layout === "custom" && (
          <input
            className="design-custom-width"
            type="number"
            min={240}
            max={2400}
            value={customWidth}
            onChange={(event) => setCustomWidth(Math.max(0, Math.min(2400, Number(event.target.value) || 0)))}
            onBlur={() => setCustomWidth((value) => Math.max(240, Math.min(2400, value || 240)))}
            aria-label="Custom preview width"
          />
        )}
      </div>
      <div className="artifact-design-frame">
        <ScaledArtifactFrame
          src={`/api/artifacts/${encodeURIComponent(artifactId)}/raw`}
          viewportWidth={viewport.width}
          viewportHeight={viewport.height}
        />
      </div>
    </div>
  );
}

function ArtifactSlideView({ artifactId }: { artifactId: string }) {
  return (
    <div className="artifact-slide-view">
      <div className="slide-stage">
        <ScaledArtifactFrame
          src={`/api/artifacts/${encodeURIComponent(artifactId)}/raw`}
          viewportWidth={1280}
          viewportHeight={720}
        />
      </div>
    </div>
  );
}

export function ArtifactPreview({
  artifactId,
  initial,
  compact = false,
  thumbnail = false,
  className = "",
  full = false,
  onClose,
}: Props) {
  const [artifact, setArtifact] = useState<Artifact | null>(initial ?? null);
  const [content, setContent] = useState<string | null>(null);
  const [raw, setRaw] = useState(false);
  const [loading, setLoading] = useState(() => !initial || !["html", "design", "slides"].includes(initial.type));
  const [error, setError] = useState<string | null>(null);

  const visual = artifact ? ["html", "design", "slides"].includes(artifact.type) : false;
  const markdownLike =
    artifact?.type === "markdown" || (artifact?.type === "docs" && ["md", "mdx", "markdown"].includes(extension(artifact.filename)));

  useEffect(() => {
    let cancelled = false;
    setArtifact(initial ?? null);
    setContent(null);
    setRaw(false);
    setError(null);
    setLoading(true);
    void (async () => {
      try {
        const meta = initial ? { artifact: initial } : await api.artifact(artifactId);
        if (cancelled) return;
        setArtifact(meta.artifact);
        if (["html", "design", "slides"].includes(meta.artifact.type)) {
          setLoading(false);
          return;
        }
        const full = await api.artifactContent(artifactId);
        if (!cancelled) {
          setContent(full.content);
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError((err as Error).message);
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [artifactId, initial]);

  useEffect(() => {
    if (!onClose) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const ensureContent = async () => {
    if (content !== null) return;
    try {
      const full = await api.artifactContent(artifactId);
      setContent(full.content);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const toggleRaw = async () => {
    if (!raw) await ensureContent();
    setRaw((value) => !value);
  };

  const csvRows = useMemo(() => {
    if (artifact?.type !== "csv" || content === null) return [];
    const delimiter = detectDelimiter(content, artifact.filename);
    return parseCsv(content, delimiter, full ? 5000 : 300, full ? 200 : 40);
  }, [artifact, content, full]);

  const codeLanguage = artifact ? LANGUAGE[extension(artifact.filename)] ?? "" : "";
  const bodyHeight = thumbnail ? 200 : compact ? 220 : 420;
  const rawSrc = `/api/artifacts/${encodeURIComponent(artifactId)}/raw`;
  const wrapText = artifact?.type === "text" || artifact?.type === "docs";

  return (
    <div
      className={`asset-preview${compact ? " compact" : ""}${thumbnail ? " thumbnail" : ""}${full ? " full" : ""} ${className}`.trim()}
    >
      {!thumbnail && (
        <div className="asset-preview-head">
          {full && onClose && (
            <button className="asset-action" onClick={onClose} title="Back to artifacts" aria-label="Back to artifacts">
              <ArrowLeft size={14} />
              <span>Back</span>
            </button>
          )}
          <span className="asset-preview-icon" aria-hidden="true">
            {artifact ? <ArtifactTypeIcon type={artifact.type} size={15} /> : <FileText size={15} />}
          </span>
          <span className="asset-preview-title" title={artifact?.file ?? artifactId}>
            {artifact?.title ?? "Artifact"}
          </span>
          <span className="asset-badge">{artifact?.type ?? "artifact"}</span>
          <span className="asset-preview-actions">
            <button
              type="button"
              className={`asset-action${raw ? " active" : ""}`}
              onClick={() => void toggleRaw()}
              title={raw ? "Show rendered view" : "Show raw content"}
              aria-pressed={raw}
            >
              {raw ? <Eye size={14} /> : <Code2 size={14} />}
              <span>{raw ? "Rendered" : "Raw"}</span>
            </button>
            {visual && (
              <a className="asset-action" href={rawSrc} target="_blank" rel="noreferrer" title="Open in a new tab">
                <ExternalLink size={14} />
              </a>
            )}
            <a className="asset-action" href={`/api/artifacts/${encodeURIComponent(artifactId)}/download`} title="Download artifact">
              <Download size={14} />
            </a>
          </span>
        </div>
      )}

      {error && <div className="error-box asset-error">{error}</div>}
      {loading ? (
        <div className="asset-loading">
          <Loader2 size={16} className="spin" /> Loading artifact…
        </div>
      ) : (
        <div
          className={`asset-preview-body${full ? " full" : ""}`}
          style={full ? undefined : { height: bodyHeight }}
        >
          {raw ? (
            <pre className={`asset-raw${wrapText ? " wrap" : ""}`}>{content ?? ""}</pre>
          ) : visual && artifact ? (
            artifact.type === "design" ? (
              full ? (
                <ArtifactDesignView artifactId={artifact.id} />
              ) : (
                <ScaledArtifactFrame
                  src={rawSrc}
                  viewportWidth={1200}
                  viewportHeight={800}
                />
              )
            ) : artifact.type === "slides" ? (
              full ? (
                <ArtifactSlideView artifactId={artifact.id} />
              ) : (
                <ScaledArtifactFrame
                  src={rawSrc}
                  viewportWidth={1280}
                  viewportHeight={720}
                />
              )
            ) : (
              <iframe
                className="asset-frame"
                title={artifact.title}
                src={rawSrc}
                sandbox="allow-scripts allow-forms allow-modals allow-popups"
              />
            )
          ) : markdownLike && content !== null ? (
            <div className="asset-markdown">
              <Markdown text={content} />
            </div>
          ) : artifact?.type === "csv" && content !== null ? (
            <div className="asset-table-wrap">
              <table className="asset-table">
                <tbody>
                  {csvRows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {row.map((cell, cellIndex) =>
                        rowIndex === 0 ? (
                          <th key={cellIndex}>{cell}</th>
                        ) : (
                          <td key={cellIndex}>{cell}</td>
                        ),
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : artifact?.type === "json" && content !== null ? (
            <div className="asset-code">
              <Markdown text={`\`\`\`json\n${(() => {
                try {
                  return JSON.stringify(JSON.parse(content), null, 2);
                } catch {
                  return content;
                }
              })()}\n\`\`\``} />
            </div>
          ) : artifact?.type === "code_file" && content !== null ? (
            <div className="asset-code">
              <Markdown text={`\`\`\`${codeLanguage}\n${content}\n\`\`\``} />
            </div>
          ) : (
            <pre className={`asset-raw${wrapText ? " wrap" : ""}`}>{content ?? "Preview unavailable."}</pre>
          )}
        </div>
      )}
    </div>
  );
}
