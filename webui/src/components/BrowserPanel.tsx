import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { copyText } from "../lib/clipboard.ts";

interface Props {
  sessionId: string;
  /** URLs embedded by this chat's embed_url calls. */
  urls: string[];
  focus?: { url: string; nonce: number } | null;
  /** Called once a focus URL has been opened, so the parent can clear it. */
  onFocusHandled?: () => void;
}

const STORAGE_PREFIX = "mistgram.browser.";
const MAX_HISTORY = 50;

function storageKey(sessionId: string): string {
  return `${STORAGE_PREFIX}${sessionId}`;
}

function readStored(sessionId: string): string | null {
  try {
    return sessionStorage.getItem(storageKey(sessionId));
  } catch {
    return null;
  }
}

function normalizeUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * Browser-style preview: address bar, history, reload, copy and an iframe that can load any
 * http(s) URL, including local dev servers. Sites that refuse framing stay blank, so the
 * toolbar always offers opening the page in a real browser tab.
 */
export function BrowserPanel({ sessionId, urls, focus, onFocusHandled }: Props) {
  const [initialUrl] = useState(() => readStored(sessionId));
  const [nav, setNav] = useState<{ stack: string[]; pos: number }>(() =>
    initialUrl ? { stack: [initialUrl], pos: 0 } : { stack: [], pos: -1 },
  );
  const [input, setInput] = useState(initialUrl ?? "");
  const [reloadKey, setReloadKey] = useState(0);
  const [loading, setLoading] = useState(Boolean(initialUrl));
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastFocus = useRef(0);
  const copyTimer = useRef<number | null>(null);

  const current = nav.pos >= 0 ? nav.stack[nav.pos] ?? null : null;

  const navigateTo = useCallback((next: string) => {
    setNav((prev) => {
      const head = prev.stack.slice(0, prev.pos + 1);
      if (head[head.length - 1] === next) return prev;
      const stack = [...head, next].slice(-MAX_HISTORY);
      return { stack, pos: stack.length - 1 };
    });
    setInput(next);
    setReloadKey((value) => value + 1);
    setLoading(true);
    setError(null);
  }, []);

  useEffect(() => {
    if (!focus?.url) return;
    if (focus.nonce <= lastFocus.current) return;
    lastFocus.current = focus.nonce;
    navigateTo(normalizeUrl(focus.url) ?? focus.url);
    onFocusHandled?.();
  }, [focus?.nonce, focus?.url, navigateTo, onFocusHandled]);

  useEffect(() => {
    if (!current) return;
    try {
      sessionStorage.setItem(storageKey(sessionId), current);
    } catch {
      // Storage can be unavailable (private mode); the panel still works in memory.
    }
  }, [current, sessionId]);

  useEffect(() => {
    return () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    };
  }, []);

  const go = (event?: FormEvent) => {
    event?.preventDefault();
    const next = normalizeUrl(input);
    if (!next) {
      setError("Enter an http:// or https:// URL.");
      return;
    }
    navigateTo(next);
  };

  const back = () => {
    if (nav.pos <= 0) return;
    const pos = nav.pos - 1;
    setNav({ ...nav, pos });
    setInput(nav.stack[pos]);
    setReloadKey((value) => value + 1);
    setLoading(true);
  };

  const forward = () => {
    if (nav.pos >= nav.stack.length - 1) return;
    const pos = nav.pos + 1;
    setNav({ ...nav, pos });
    setInput(nav.stack[pos]);
    setReloadKey((value) => value + 1);
    setLoading(true);
  };

  const reload = () => {
    if (!current) return;
    setLoading(true);
    setError(null);
    setReloadKey((value) => value + 1);
  };

  const copy = async () => {
    if (!current) return;
    if (!(await copyText(current))) return;
    setCopied(true);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
  };

  const insecure =
    Boolean(current) && current!.startsWith("http://") && window.location.protocol === "https:";

  return (
    <div className="browser-panel">
      <div className="browser-toolbar">
        <button
          type="button"
          className="icon-btn"
          onClick={back}
          disabled={nav.pos <= 0}
          title="Back"
          aria-label="Back"
        >
          <ArrowLeft size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={forward}
          disabled={nav.pos >= nav.stack.length - 1}
          title="Forward"
          aria-label="Forward"
        >
          <ArrowRight size={15} />
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={reload}
          disabled={!current}
          title="Reload page"
          aria-label="Reload page"
        >
          <RefreshCw size={14} className={loading ? "spin" : undefined} />
        </button>
        <form className="browser-url" onSubmit={go}>
          <Globe size={14} aria-hidden="true" />
          <input
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setError(null);
            }}
            placeholder="https://example.com or http://localhost:3000"
            aria-label="Page URL"
            spellCheck={false}
          />
          <button type="submit" className="browser-go" title="Load this URL">
            Go
          </button>
        </form>
        <button
          type="button"
          className="icon-btn"
          onClick={() => void copy()}
          disabled={!current}
          title={copied ? "Copied" : "Copy URL"}
          aria-label={copied ? "Copied" : "Copy URL"}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
        <a
          className="icon-btn browser-external"
          href={current ?? "#"}
          target="_blank"
          rel="noreferrer noopener"
          title="Open in a new browser tab"
          aria-label="Open in a new browser tab"
          aria-disabled={!current}
          onClick={(event) => {
            if (!current) event.preventDefault();
          }}
        >
          <ExternalLink size={14} />
        </a>
      </div>

      {urls.length > 0 && (
        <div className="browser-chips" aria-label="Pages embedded in this chat">
          {urls.map((url) => (
            <button
              key={url}
              type="button"
              className={`browser-chip${url === current ? " active" : ""}`}
              onClick={() => navigateTo(url)}
              title={url}
            >
              <Globe size={12} aria-hidden="true" />
              <span>{hostOf(url)}</span>
            </button>
          ))}
        </div>
      )}

      {insecure && (
        <div className="browser-hint warn">
          This page is served over http inside an https app. The browser may block it — open it in a new tab if it
          stays blank.
        </div>
      )}
      {error && <div className="browser-hint error">{error}</div>}

      {current ? (
        <div className="browser-frame-wrap">
          {loading && (
            <div className="browser-loading">
              <Loader2 size={15} className="spin" /> Loading {hostOf(current)}…
            </div>
          )}
          <iframe
            key={`${current}-${reloadKey}`}
            className="browser-frame"
            title={`Embedded page: ${hostOf(current)}`}
            src={current}
            sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-same-origin"
            referrerPolicy="no-referrer"
            allow="clipboard-read; clipboard-write; fullscreen"
            onLoad={() => setLoading(false)}
          />
          <div className="browser-foot">
            <span className="browser-foot-url" title={current}>
              {current}
            </span>
            <span className="browser-foot-note">
              Some sites refuse to be embedded. Use the external-link button if the page stays blank.
            </span>
          </div>
        </div>
      ) : (
        <div className="browser-empty">
          <Globe size={28} />
          <strong>No page open</strong>
          <span>Embedded pages and any http(s) URL — including localhost — load here.</span>
          {urls.length > 0 ? (
            <div className="browser-list">
              <div className="browser-list-head">Embedded in this chat</div>
              {urls.map((url) => (
                <button
                  key={url}
                  type="button"
                  className="browser-list-item"
                  onClick={() => navigateTo(url)}
                  title={url}
                >
                  <Globe size={14} />
                  <span className="browser-list-url">{url}</span>
                </button>
              ))}
            </div>
          ) : (
            <span className="browser-empty-hint">
              Ask the agent to embed a URL, or type one in the address bar above.
            </span>
          )}
        </div>
      )}
    </div>
  );
}
