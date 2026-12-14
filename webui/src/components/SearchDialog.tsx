import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { api } from "../lib/api.ts";
import type { SearchResult } from "../lib/types.ts";

interface Props {
  open: boolean;
  onClose: () => void;
  onOpenResult: (sessionId: string, messageId: string | null) => void;
  sessionId?: string | null;
  sessionTitle?: string | null;
}

function Highlight({ text, query }: { text: string; query: string }) {
  const index = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (index < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length)}
    </>
  );
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function SearchDialog({ open, onClose, onOpenResult, sessionId, sessionTitle }: Props) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [scope, setScope] = useState<"session" | "all">(sessionId ? "session" : "all");
  const inputRef = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setResults([]);
    setError(null);
    setActive(0);
    setScope(sessionId ? "session" : "all");
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [open, sessionId]);

  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (!q) {
      requestId.current++;
      setResults([]);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    const id = ++requestId.current;
    const timer = window.setTimeout(() => {
      api
        .search(q, scope === "session" ? sessionId ?? undefined : undefined)
        .then((res) => {
          if (id !== requestId.current) return;
          setResults(res.results);
          setActive(0);
          setLoading(false);
        })
        .catch((err) => {
          if (id !== requestId.current) return;
          setError((err as Error).message);
          setLoading(false);
        });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query, open, scope, sessionId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActive((index) => Math.min(index + 1, results.length - 1));
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActive((index) => Math.max(index - 1, 0));
      }
      if (event.key === "Enter" && results[active]) {
        event.preventDefault();
        const result = results[active];
        onOpenResult(result.sessionId, result.messageId);
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, results, active, onClose, onOpenResult]);

  useEffect(() => {
    document.getElementById(`search-result-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const changeScope = (next: "session" | "all") => {
    if (next === scope) return;
    requestId.current++;
    setScope(next);
    setResults([]);
    setActive(0);
    setError(null);
    if (query.trim()) setLoading(true);
  };

  const groups = useMemo(() => {
    const map = new Map<string, { title: string; items: { result: SearchResult; index: number }[] }>();
    results.forEach((result, index) => {
      let group = map.get(result.sessionId);
      if (!group) {
        group = { title: result.title, items: [] };
        map.set(result.sessionId, group);
      }
      group.items.push({ result, index });
    });
    return [...map.entries()];
  }, [results]);

  if (!open) return null;

  return (
    <div className="search-overlay" onClick={onClose}>
      <div
        className="search-dialog"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={scope === "session" ? "Search in chat" : "Search chats"}
      >
        <div className="search-head">
          <Search size={18} />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={scope === "session" ? "Search this chat…" : "Search across all chats…"}
            aria-label={scope === "session" ? "Search this chat" : "Search across all chats"}
          />
          <button className="icon-btn" onClick={onClose} title="Close search" aria-label="Close search">
            <X size={16} />
          </button>
        </div>

        <div className="search-scope">
          <button
            type="button"
            className={scope === "session" ? "active" : ""}
            onClick={() => changeScope("session")}
            disabled={!sessionId}
            aria-pressed={scope === "session"}
          >
            This chat
          </button>
          <button
            type="button"
            className={scope === "all" ? "active" : ""}
            onClick={() => changeScope("all")}
            aria-pressed={scope === "all"}
          >
            All chats
          </button>
          {scope === "session" && sessionTitle && <span className="search-scope-label">{sessionTitle}</span>}
        </div>

        <div className="search-results">
          {!query.trim() && (
            <div className="search-hint">
              Search {scope === "session" ? "this chat's" : "every chat's"} messages, reasoning, and tool output. Use{" "}
              <kbd>↑</kbd> <kbd>↓</kbd> to move and <kbd>Enter</kbd> to jump.
            </div>
          )}
          {query.trim() && loading && <div className="search-hint">Searching…</div>}
          {query.trim() && !loading && error && <div className="error-box">{error}</div>}
          {query.trim() && !loading && !error && results.length === 0 && (
            <div className="search-hint">No matches for “{query.trim()}”.</div>
          )}
          {groups.map(([sessionId, group]) => (
            <div className="search-group" key={sessionId}>
              <div className="search-group-title" title={group.title}>
                {group.title || "New chat"}
              </div>
              {group.items.map(({ result, index }) => (
                <button
                  type="button"
                  id={`search-result-${index}`}
                  key={`${result.sessionId}-${result.seq}-${index}`}
                  className={`search-result${index === active ? " active" : ""}`}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => {
                    onOpenResult(result.sessionId, result.messageId);
                    onClose();
                  }}
                >
                  <span className={`search-role ${result.role}`}>{result.role === "assistant" ? "Mistgram" : result.role === "user" ? "You" : "Tool"}</span>
                  <span className="search-snippet">
                    <Highlight text={result.snippet} query={query.trim()} />
                  </span>
                  <span className="search-time">{formatDate(result.ts)}</span>
                </button>
              ))}
            </div>
          ))}
        </div>

        <div className="search-foot">
          <span>
            {results.length
              ? `${results.length} result${results.length === 1 ? "" : "s"} in ${scope === "session" ? "this chat" : "all chats"}`
              : scope === "session"
                ? "This chat"
                : "All chats"}
          </span>
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> navigate · <kbd>Enter</kbd> open · <kbd>Esc</kbd> close
          </span>
        </div>
      </div>
    </div>
  );
}
