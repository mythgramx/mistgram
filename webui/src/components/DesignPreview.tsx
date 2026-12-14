import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Download, ExternalLink, Loader2, Monitor, Smartphone, Tablet } from "lucide-react";
import { api } from "../lib/api.ts";
import type { Design } from "../lib/types.ts";

export type DesignLayout = "desktop" | "tablet" | "mobile" | "custom";

export interface DesignViewport {
  width: number;
  height: number;
}

export const DESIGN_PRESETS: Record<Exclude<DesignLayout, "custom">, DesignViewport> = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 834, height: 1112 },
  mobile: { width: 390, height: 844 },
};

export function designViewport(layout: DesignLayout, customWidth = 1100): DesignViewport {
  if (layout === "custom") {
    return { width: Math.max(240, Math.min(2400, customWidth)), height: 900 };
  }
  return DESIGN_PRESETS[layout];
}

/**
 * Renders the stored design at a fixed browser viewport, then scales the whole iframe down to
 * fit its host. Using a real viewport (instead of shrinking the iframe element) keeps desktop
 * layouts intact in thumbnails, the modal preview and the design canvas.
 */
export const DesignFrame = memo(function DesignFrame({
  designId,
  viewportWidth = 1440,
  viewportHeight = 900,
  className = "",
  interactive,
  scrollable = false,
}: {
  designId: string;
  viewportWidth?: number;
  viewportHeight?: number;
  className?: string;
  interactive?: boolean;
  scrollable?: boolean;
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
    <div
      ref={host}
      className={`design-frame-fit ${interactive ? "interactive" : ""} ${className}`.trim()}
    >
      <iframe
        className="design-frame-scaled"
        title="Design preview"
        sandbox="allow-scripts allow-forms allow-modals allow-popups"
        scrolling={interactive || scrollable ? "auto" : "no"}
        src={`/api/designs/${encodeURIComponent(designId)}/raw?embed=1${interactive || scrollable ? "&scroll=1" : ""}`}
        style={{
          width: viewportWidth,
          height: viewportHeight,
          opacity: scale ? 1 : 0,
          pointerEvents:
            interactive === undefined ? undefined : interactive ? "auto" : "none",
          touchAction: interactive ? "auto" : undefined,
          transform: `translate(-50%, -50%) scale(${scale || 0.001})`,
        }}
      />
    </div>
  );
});

export function DesignPreview({ designId, compact = false }: { designId: string; compact?: boolean }) {
  const [design, setDesign] = useState<Design | null>(null);
  const [layout, setLayout] = useState<DesignLayout>("desktop");
  const [customWidth, setCustomWidth] = useState(1100);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .design(designId)
      .then((res) => !cancelled && setDesign(res.design))
      .catch((err) => !cancelled && setError((err as Error).message));
    return () => {
      cancelled = true;
    };
  }, [designId]);

  if (error) return <div className="error-box asset-error">{error}</div>;
  if (!design) {
    return (
      <div className="asset-loading">
        <Loader2 size={16} className="spin" /> Loading design…
      </div>
    );
  }

  const viewport = designViewport(layout, customWidth);
  const layouts: { value: DesignLayout; label: string; icon: typeof Monitor }[] = [
    { value: "desktop", label: "Desktop", icon: Monitor },
    { value: "tablet", label: "Tablet", icon: Tablet },
    { value: "mobile", label: "Mobile", icon: Smartphone },
    { value: "custom", label: "Custom", icon: Monitor },
  ];

  return (
    <div className={`design-preview${compact ? " compact" : ""}`}>
      <div className="design-preview-head">
        <span className="asset-preview-title">{design.name}</span>
        <span className="asset-badge">design</span>
        <span className="design-preview-spacer" />
        <span className="design-viewport-size">
          {viewport.width} × {viewport.height}
        </span>
        <a className="asset-action" href={`/api/designs/${encodeURIComponent(design.id)}/download`} title="Download HTML">
          <Download size={14} />
        </a>
        <a
          className="asset-action"
          href={`/api/designs/${encodeURIComponent(design.id)}/raw`}
          target="_blank"
          rel="noreferrer"
          title="Open in a new tab"
        >
          <ExternalLink size={14} />
        </a>
      </div>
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
      <DesignFrame
        designId={design.id}
        viewportWidth={viewport.width}
        viewportHeight={viewport.height}
        className={`design-preview-frame${compact ? " compact" : ""}`}
        interactive
      />
    </div>
  );
}
