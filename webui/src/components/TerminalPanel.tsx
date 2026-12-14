import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { ClipboardPaste, Copy, PlugZap, RotateCcw, Trash2 } from "lucide-react";
import "@xterm/xterm/css/xterm.css";

const TERMINAL_THEME = {
  background: "#000000",
  foreground: "#ededed",
  cursor: "#ededed",
  cursorAccent: "#000000",
  selectionBackground: "rgba(255, 255, 255, 0.22)",
  black: "#1f1f1f",
  red: "#ff6b6b",
  green: "#3ddc84",
  yellow: "#d8b45a",
  blue: "#7aa2f7",
  magenta: "#c792ea",
  cyan: "#56d4dd",
  white: "#d4d4d4",
  brightBlack: "#808080",
  brightRed: "#ff8787",
  brightGreen: "#5eeaa0",
  brightYellow: "#e8c97a",
  brightBlue: "#9bb8ff",
  brightMagenta: "#d8a8ff",
  brightCyan: "#7ee7ee",
  brightWhite: "#ffffff",
};

type Status = "connecting" | "connected" | "exited" | "error";

interface TerminalMessage {
  type?: string;
  data?: string;
  shell?: string;
  cwd?: string;
  code?: number | null;
  message?: string;
}

function terminalStorageKey(sessionId: string, workspace: string): string {
  return `mistgram.terminal.${sessionId}.${workspace}`;
}

function randomTerminalId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "");
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function terminalIdFor(sessionId: string, workspace: string): string {
  const key = terminalStorageKey(sessionId, workspace);
  try {
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const id = randomTerminalId();
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return randomTerminalId();
  }
}

function shortPath(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 2) return path;
  return `…/${parts.slice(-2).join("/")}`;
}

export function TerminalPanel({ sessionId, workspace }: { sessionId: string; workspace: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const connectRef = useRef<() => void>(() => {});
  const [status, setStatus] = useState<Status>("connecting");
  const [shell, setShell] = useState("shell");
  const [cwd, setCwd] = useState(workspace);

  useEffect(() => {
    if (!workspace) return;
    const host = hostRef.current;
    if (!host) return;

    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      cursorStyle: "bar",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
      fontSize: 12.5,
      lineHeight: 1.22,
      letterSpacing: 0,
      scrollback: 8000,
      theme: TERMINAL_THEME,
      macOptionIsMeta: true,
      rightClickSelectsWord: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(host);
    termRef.current = term;

    const id = terminalIdFor(sessionId, workspace);
    let disposed = false;
    let socket: WebSocket | null = null;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;

    const fitToHost = () => {
      try {
        fit.fit();
      } catch {
        /* host has no size yet */
      }
    };

    const connect = () => {
      if (disposed) return;
      if (socket) {
        socket.onclose = null;
        socket.onerror = null;
        socket.onmessage = null;
        socket.close();
      }
      setStatus("connecting");
      const protocol = location.protocol === "https:" ? "wss" : "ws";
      const params = new URLSearchParams({
        id,
        cwd: workspace,
        cols: String(term.cols),
        rows: String(term.rows),
      });
      const ws = new WebSocket(`${protocol}://${location.host}/api/terminal?${params.toString()}`);
      socket = ws;
      socketRef.current = ws;

      ws.onopen = () => {
        if (!disposed) setStatus("connected");
      };
      ws.onmessage = (event) => {
        if (disposed) return;
        let message: TerminalMessage;
        try {
          message = JSON.parse(event.data as string) as TerminalMessage;
        } catch {
          return;
        }
        if (message.type === "output" && typeof message.data === "string") {
          term.write(message.data);
          return;
        }
        if (message.type === "ready") {
          if (message.shell) setShell(message.shell);
          if (message.cwd) setCwd(message.cwd);
          setStatus("connected");
          term.focus();
          return;
        }
        if (message.type === "exit") {
          setStatus("exited");
          const code = typeof message.code === "number" ? ` with code ${message.code}` : "";
          term.write(`\r\n\x1b[38;5;244m[process exited${code}]\x1b[0m\r\n`);
          return;
        }
        if (message.type === "error" && message.message) {
          setStatus("error");
          term.write(`\r\n\x1b[31m${message.message}\x1b[0m\r\n`);
        }
      };
      ws.onerror = () => {
        if (!disposed) setStatus("error");
      };
      ws.onclose = () => {
        if (disposed) return;
        setStatus((current) => (current === "exited" ? current : "error"));
      };
    };

    connectRef.current = connect;

    const dataSub = term.onData((data) => {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "input", data }));
      }
    });

    const resizeSub = term.onResize(({ cols, rows }) => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "resize", cols, rows }));
        }
      }, 150);
    });

    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      const key = event.key.toLowerCase();
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && event.shiftKey && key === "c") {
        const selection = term.getSelection();
        if (selection) void navigator.clipboard.writeText(selection).catch(() => {});
        return false;
      }
      if (modifier && event.shiftKey && key === "v") {
        void navigator.clipboard
          .readText()
          .then((text) => term.paste(text))
          .catch(() => {});
        return false;
      }
      return true;
    });

    const observer = new ResizeObserver(() => requestAnimationFrame(fitToHost));
    observer.observe(host);

    requestAnimationFrame(() => {
      if (disposed) return;
      fitToHost();
      connect();
      term.focus();
    });

    return () => {
      disposed = true;
      connectRef.current = () => {};
      observer.disconnect();
      dataSub.dispose();
      resizeSub.dispose();
      if (resizeTimer) clearTimeout(resizeTimer);
      if (socket) {
        socket.onclose = null;
        socket.onerror = null;
        socket.onmessage = null;
        socket.close();
      }
      socketRef.current = null;
      term.dispose();
      termRef.current = null;
    };
  }, [sessionId, workspace]);

  const restart = useCallback(() => {
    const term = termRef.current;
    const socket = socketRef.current;
    if (!term) return;
    term.reset();
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "restart" }));
      setStatus("connecting");
    } else {
      connectRef.current();
    }
    term.focus();
  }, []);

  const reconnect = useCallback(() => {
    restart();
  }, [restart]);

  const clear = useCallback(() => {
    termRef.current?.clear();
    termRef.current?.focus();
  }, []);

  const copySelection = useCallback(() => {
    const selection = termRef.current?.getSelection();
    if (selection) void navigator.clipboard.writeText(selection).catch(() => {});
    termRef.current?.focus();
  }, []);

  const paste = useCallback(() => {
    void navigator.clipboard
      .readText()
      .then((text) => termRef.current?.paste(text))
      .catch(() => {});
    termRef.current?.focus();
  }, []);

  return (
    <div className="terminal-panel">
      <div className="terminal-toolbar">
        <span className={`terminal-status-dot ${status}`} aria-hidden="true" />
        <span className="terminal-shell">{shell}</span>
        <span className="terminal-cwd" title={cwd}>
          {shortPath(cwd)}
        </span>
        <div className="terminal-actions">
          <button type="button" className="icon-btn" onClick={copySelection} title="Copy selection">
            <Copy size={13} />
          </button>
          <button type="button" className="icon-btn" onClick={paste} title="Paste">
            <ClipboardPaste size={13} />
          </button>
          <button type="button" className="icon-btn" onClick={clear} title="Clear terminal">
            <Trash2 size={13} />
          </button>
          <button type="button" className="icon-btn" onClick={restart} title="Restart shell">
            <RotateCcw size={13} />
          </button>
          {(status === "error" || status === "exited") && (
            <button type="button" className="icon-btn terminal-reconnect" onClick={reconnect} title="Reconnect">
              <PlugZap size={13} />
            </button>
          )}
        </div>
      </div>
      <div className="terminal-host" ref={hostRef} />
    </div>
  );
}
