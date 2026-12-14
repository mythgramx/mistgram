import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

type Edge = "left" | "right";

export const SIDEBAR_WIDTH_KEYS = {
  global: "mistgram.sidebar.width",
  panelMenu: "mistgram.panel.menu.width",
  panelFull: "mistgram.panel.full.width",
} as const;

export const SIDEBAR_WIDTH_DEFAULTS = {
  global: 284,
  panelMenu: 320,
  panelFull: 720,
} as const;

export const SIDEBAR_WIDTHS_RESET_EVENT = "mistgram:sidebar-widths-reset";

interface Options {
  storageKey: string;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  edge: Edge;
  label: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function storedWidth(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function hasStoredWidth(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

export function readSidebarWidth(key: string, fallback: number): number {
  return storedWidth(key, fallback);
}

export function hasSidebarWidth(key: string): boolean {
  return hasStoredWidth(key);
}

export function resetSidebarWidths(keys: readonly string[] = Object.values(SIDEBAR_WIDTH_KEYS)): void {
  for (const key of keys) {
    try {
      localStorage.removeItem(key);
    } catch {
      // Storage can be unavailable in private browsing.
    }
  }
  window.dispatchEvent(new CustomEvent(SIDEBAR_WIDTHS_RESET_EVENT, { detail: { keys } }));
}

function appScale(): number {
  const app = document.querySelector<HTMLElement>(".app");
  return (app && Number(getComputedStyle(app).zoom)) || 1;
}

export function useResizable({ storageKey, defaultWidth, minWidth, maxWidth, edge, label }: Options) {
  const [width, setWidth] = useState(() => clamp(storedWidth(storageKey, defaultWidth), minWidth, maxWidth));
  const [custom, setCustom] = useState(() => hasStoredWidth(storageKey));
  const [resizing, setResizing] = useState(false);
  const widthRef = useRef(width);
  const startRef = useRef<{ x: number; width: number } | null>(null);
  const movedRef = useRef(false);

  useEffect(() => {
    widthRef.current = width;
  }, [width]);

  useEffect(() => {
    return () => document.body.classList.remove("resizing-sidebar");
  }, []);

  const apply = useCallback(
    (next: number) => {
      const clamped = clamp(next, minWidth, maxWidth);
      widthRef.current = clamped;
      setWidth(clamped);
      setCustom(true);
    },
    [maxWidth, minWidth],
  );

  const reset = useCallback(() => {
    widthRef.current = defaultWidth;
    setWidth(defaultWidth);
    setCustom(false);
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // Storage can be unavailable in private browsing.
    }
  }, [defaultWidth, storageKey]);

  useEffect(() => {
    const onReset = (event: Event) => {
      const detail = (event as CustomEvent<{ keys?: readonly string[] }>).detail;
      if (detail?.keys && !detail.keys.includes(storageKey)) return;
      reset();
    };
    window.addEventListener(SIDEBAR_WIDTHS_RESET_EVENT, onReset);
    return () => window.removeEventListener(SIDEBAR_WIDTHS_RESET_EVENT, onReset);
  }, [reset, storageKey]);

  const persist = useCallback(
    (next: number) => {
      try {
        localStorage.setItem(storageKey, String(Math.round(next)));
      } catch {
        // Storage can be unavailable in private browsing; resizing still works for this visit.
      }
    },
    [storageKey],
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    const panel = event.currentTarget.parentElement;
    const visualWidth = panel ? panel.getBoundingClientRect().width / appScale() : widthRef.current;
    startRef.current = { x: event.clientX, width: visualWidth };
    movedRef.current = false;
    setResizing(true);
    document.body.classList.add("resizing-sidebar");
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort; move events still reach the handle in most browsers.
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = startRef.current;
    if (!start) return;
    event.preventDefault();
    const delta = (event.clientX - start.x) / appScale();
    if (delta === 0) return;
    movedRef.current = true;
    apply(edge === "left" ? start.width + delta : start.width - delta);
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!startRef.current) return;
    startRef.current = null;
    const moved = movedRef.current;
    movedRef.current = false;
    setResizing(false);
    document.body.classList.remove("resizing-sidebar");
    if (moved) persist(widthRef.current);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // The pointer may already be released.
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 32 : 16;
    const panel = event.currentTarget.parentElement;
    const current = panel ? panel.getBoundingClientRect().width / appScale() : widthRef.current;
    let next: number | null = null;
    if (event.key === "ArrowLeft") next = edge === "left" ? current - step : current + step;
    if (event.key === "ArrowRight") next = edge === "left" ? current + step : current - step;
    if (next === null) return;
    event.preventDefault();
    apply(next);
    persist(widthRef.current);
  };

  const onDoubleClick = () => {
    reset();
  };

  const handleProps: HTMLAttributes<HTMLDivElement> = {
    role: "separator",
    "aria-orientation": "vertical",
    "aria-valuenow": Math.round(width),
    "aria-valuemin": minWidth,
    "aria-valuemax": maxWidth,
    "aria-label": label,
    tabIndex: 0,
    title: `${label} — drag, or use arrow keys. Double-click to reset.`,
    onPointerDown,
    onPointerMove,
    onPointerUp: endDrag,
    onPointerCancel: endDrag,
    onKeyDown,
    onDoubleClick,
  };

  return { width, custom, resizing, handleProps };
}
