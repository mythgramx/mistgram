import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  Download,
  ExternalLink,
  Hand,
  Maximize2,
  Minus,
  Monitor,
  Plus,
  SlidersHorizontal,
  Smartphone,
  Tablet,
  X,
} from "lucide-react";
import type { Design } from "../lib/types.ts";
import { DesignFrame, designViewport, type DesignLayout } from "./DesignPreview.tsx";

const NODE_WIDTH = 460;
const NODE_FRAME_HEIGHT = 300;
const NODE_LABEL_HEIGHT = 52;
const NODE_HEIGHT = NODE_FRAME_HEIGHT + NODE_LABEL_HEIGHT;
const GAP = 44;
const PADDING = 36;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2.2;

const LAYOUTS: { value: Exclude<DesignLayout, "custom">; label: string; icon: typeof Monitor }[] = [
  { value: "desktop", label: "Desktop", icon: Monitor },
  { value: "tablet", label: "Tablet", icon: Tablet },
  { value: "mobile", label: "Mobile", icon: Smartphone },
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function DesignCanvas({
  designs,
  selectedId,
  onSelect,
  focus,
}: {
  designs: Design[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  focus?: { id: string; nonce: number } | null;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const touches = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinch = useRef<{
    distance: number;
    zoom: number;
    centerX: number;
    centerY: number;
  } | null>(null);
  const interacted = useRef(false);
  const [zoom, setZoom] = useState(0.8);
  const zoomRef = useRef(zoom);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [hand, setHand] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [layouts, setLayouts] = useState<Record<string, DesignLayout>>({});
  const [customWidth, setCustomWidth] = useState(1100);

  zoomRef.current = zoom;

  const worldWidth = PADDING * 2 + NODE_WIDTH;
  const worldHeight =
    PADDING * 2 + Math.max(1, designs.length) * NODE_HEIGHT + Math.max(0, designs.length - 1) * GAP;

  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const fitWidth = useCallback(() => {
    const element = viewportRef.current;
    if (!element) return;
    const width = element.clientWidth;
    if (!width) return;
    const next = clamp((width - 24) / worldWidth, MIN_ZOOM, 1);
    zoomRef.current = next;
    setZoom(next);
    setPan({ x: (width - worldWidth * next) / 2, y: 16 });
  }, [worldWidth]);

  const fitAll = useCallback(() => {
    const element = viewportRef.current;
    if (!element) return;
    const width = element.clientWidth;
    const height = element.clientHeight;
    if (!width || !height) return;
    const next = clamp(Math.min((width - 24) / worldWidth, (height - 24) / worldHeight), MIN_ZOOM, MAX_ZOOM);
    zoomRef.current = next;
    setZoom(next);
    setPan({ x: (width - worldWidth * next) / 2, y: (height - worldHeight * next) / 2 });
    interacted.current = true;
  }, [worldWidth, worldHeight]);

  const zoomAt = useCallback((next: number, anchorX: number, anchorY: number) => {
    const current = zoomRef.current;
    const clamped = clamp(next, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(clamped - current) < 0.0001) return;
    setPan((value) => ({
      x: anchorX - ((anchorX - value.x) * clamped) / current,
      y: anchorY - ((anchorY - value.y) * clamped) / current,
    }));
    zoomRef.current = clamped;
    setZoom(clamped);
    interacted.current = true;
  }, []);

  useEffect(() => {
    if (interacted.current || !designs.length || !size.width) return;
    fitWidth();
  }, [designs.length, size.width, fitWidth]);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        zoomAt(
          zoomRef.current * Math.exp(-event.deltaY * 0.0015),
          event.clientX - rect.left,
          event.clientY - rect.top,
        );
      } else {
        setPan((value) => ({ x: value.x - event.deltaX, y: value.y - event.deltaY }));
        interacted.current = true;
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  useEffect(() => {
    if (!focus?.id) return;
    onSelect(focus.id);
    const index = designs.findIndex((design) => design.id === focus.id);
    const element = viewportRef.current;
    if (index < 0 || !element) return;
    const current = zoomRef.current;
    const centerX = (PADDING + NODE_WIDTH / 2) * current;
    const centerY = (PADDING + index * (NODE_HEIGHT + GAP) + NODE_FRAME_HEIGHT / 2) * current;
    setPan({ x: element.clientWidth / 2 - centerX, y: element.clientHeight / 2 - centerY });
    interacted.current = true;
  }, [focus?.nonce, designs.length, onSelect]);

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") {
      touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touches.current.size >= 2) {
        const [first, second] = [...touches.current.values()];
        const rect = event.currentTarget.getBoundingClientRect();
        drag.current = null;
        pinch.current = {
          distance: Math.hypot(second.x - first.x, second.y - first.y),
          zoom: zoomRef.current,
          centerX: (first.x + second.x) / 2 - rect.left,
          centerY: (first.y + second.y) / 2 - rect.top,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }
    }
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, a, input")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
    interacted.current = true;
  };

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch" && touches.current.has(event.pointerId)) {
      touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pinch.current && touches.current.size >= 2) {
        const activePinch = pinch.current;
        const [first, second] = [...touches.current.values()];
        const rect = event.currentTarget.getBoundingClientRect();
        const centerX = (first.x + second.x) / 2 - rect.left;
        const centerY = (first.y + second.y) / 2 - rect.top;
        const distance = Math.hypot(second.x - first.x, second.y - first.y);
        const nextZoom = activePinch.zoom * (distance / Math.max(1, activePinch.distance));
        const deltaX = centerX - activePinch.centerX;
        const deltaY = centerY - activePinch.centerY;
        zoomAt(nextZoom, centerX, centerY);
        setPan((value) => ({ x: value.x + deltaX, y: value.y + deltaY }));
        activePinch.centerX = centerX;
        activePinch.centerY = centerY;
        return;
      }
    }
    if (!drag.current) return;
    setPan({
      x: drag.current.panX + event.clientX - drag.current.x,
      y: drag.current.panY + event.clientY - drag.current.y,
    });
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    touches.current.delete(event.pointerId);
    if (touches.current.size < 2) pinch.current = null;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const selectDesign = (id: string) => {
    setHand(false);
    onSelect(id);
  };

  return (
    <div
      ref={viewportRef}
      className={`design-canvas${hand ? " hand" : ""}`}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <div className="design-canvas-grid" aria-hidden="true" />
      <div
        className="design-canvas-world"
        style={{
          width: worldWidth,
          height: worldHeight,
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
        }}
      >
        {designs.map((design, index) => {
          const selected = selectedId === design.id;
          const layout = layouts[design.id] ?? "desktop";
          const viewport = designViewport(layout, customWidth);
          return (
            <div
              key={design.id}
              className={`design-canvas-node${selected ? " selected" : ""}`}
              style={{ left: PADDING, top: PADDING + index * (NODE_HEIGHT + GAP) }}
            >
              <div className="design-canvas-frame">
                <DesignFrame
                  designId={design.id}
                  viewportWidth={viewport.width}
                  viewportHeight={viewport.height}
                  interactive={selected}
                  scrollable
                />
                {!selected && (
                  <button
                    type="button"
                    className="design-canvas-hit"
                    onClick={() => selectDesign(design.id)}
                    aria-label={`Select ${design.name}`}
                    title={`Select ${design.name}`}
                  />
                )}
                {selected && (
                  <div
                    className="design-node-options"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => event.stopPropagation()}
                  >
                    {LAYOUTS.map((option) => {
                      const Icon = option.icon;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          className={`design-node-option${layout === option.value ? " active" : ""}`}
                          onClick={() =>
                            setLayouts((value) => ({ ...value, [design.id]: option.value }))
                          }
                          title={`${option.label} layout`}
                          aria-label={`${option.label} layout`}
                          aria-pressed={layout === option.value}
                        >
                          <Icon size={13} />
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      className={`design-node-option${layout === "custom" ? " active" : ""}`}
                      onClick={() => setLayouts((value) => ({ ...value, [design.id]: "custom" }))}
                      title="Custom width"
                      aria-label="Custom width"
                      aria-pressed={layout === "custom"}
                    >
                      <SlidersHorizontal size={13} />
                    </button>
                    {layout === "custom" && (
                      <input
                        className="design-node-width"
                        type="number"
                        min={240}
                        max={2400}
                        value={customWidth}
                        onChange={(event) =>
                          setCustomWidth(Math.max(0, Math.min(2400, Number(event.target.value) || 0)))
                        }
                        onBlur={() =>
                          setCustomWidth((value) => Math.max(240, Math.min(2400, value || 240)))
                        }
                        aria-label="Custom design width"
                      />
                    )}
                    <span className="design-node-spacer" />
                    <a
                      className="design-node-option"
                      href={`/api/designs/${encodeURIComponent(design.id)}/download`}
                      title="Download HTML"
                      aria-label="Download HTML"
                    >
                      <Download size={13} />
                    </a>
                    <a
                      className="design-node-option"
                      href={`/api/designs/${encodeURIComponent(design.id)}/raw`}
                      target="_blank"
                      rel="noreferrer"
                      title="Open in a new tab"
                      aria-label="Open in a new tab"
                    >
                      <ExternalLink size={13} />
                    </a>
                    <button
                      type="button"
                      className="design-node-option"
                      onClick={() => onSelect(null)}
                      title="Close design"
                      aria-label="Close design"
                    >
                      <X size={13} />
                    </button>
                  </div>
                )}
              </div>
              <div className="design-canvas-label">
                <span className="design-canvas-name" title={design.name}>{design.name}</span>
                <span className="design-canvas-dims">
                  {viewport.width} × {viewport.height}
                </span>
              </div>
            </div>
          );
        })}
      </div>
      {hand && <div className="design-canvas-hand" aria-hidden="true" />}
      <div className="design-canvas-controls">
        <button
          type="button"
          className={`design-canvas-btn${hand ? " active" : ""}`}
          onClick={() => setHand((value) => !value)}
          title={hand ? "Switch to select" : "Pan canvas"}
          aria-label={hand ? "Switch to select" : "Pan canvas"}
          aria-pressed={hand}
        >
          <Hand size={14} />
        </button>
        <span className="design-canvas-sep" />
        <button
          type="button"
          className="design-canvas-btn"
          onClick={() => zoomAt(zoomRef.current - 0.15, size.width / 2, size.height / 2)}
          title="Zoom out"
          aria-label="Zoom out"
        >
          <Minus size={14} />
        </button>
        <span className="design-canvas-zoom">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          className="design-canvas-btn"
          onClick={() => zoomAt(zoomRef.current + 0.15, size.width / 2, size.height / 2)}
          title="Zoom in"
          aria-label="Zoom in"
        >
          <Plus size={14} />
        </button>
        <button type="button" className="design-canvas-btn" onClick={fitAll} title="Fit all designs" aria-label="Fit all designs">
          <Maximize2 size={14} />
        </button>
      </div>
    </div>
  );
}
