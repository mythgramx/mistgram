import type { SearchProvider } from "./settings.ts";

/** Every search and scrape request is bounded by two minutes, matching the tool contract. */
export const SEARCH_TIMEOUT_MS = 120_000;
export const TRUNCATION_MARKER = ".........";
export const SEARCH_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_MAX_BYTES = 6 * 1024 * 1024;

export const PROVIDER_LABELS: Record<SearchProvider, string> = {
  duckduckgo: "DuckDuckGo",
  tavily: "Tavily",
  exa: "Exa",
  serpapi: "SerpAPI",
};

/** Combine the caller's abort signal with a hard timeout so no request can hang the agent. */
export function combineSignals(signal: AbortSignal | undefined, timeoutMs = SEARCH_TIMEOUT_MS): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export interface FetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface FetchResult {
  ok: boolean;
  status: number;
  url: string;
  contentType: string;
  text: string;
  truncated: boolean;
  /** `Set-Cookie` values, so a client can keep a session across requests. */
  setCookie: string[];
}

async function readCapped(response: Response, max: number): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: "", truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    if (size + value.byteLength > max) {
      chunks.push(value.subarray(0, Math.max(0, max - size)));
      size = max;
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    size += value.byteLength;
  }
  const buffer = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  return { text: buffer.toString("utf8"), truncated };
}

/** Fetch a URL as UTF-8 text with a browser user agent, redirect following and a size cap. */
export async function fetchText(url: string, options: FetchOptions = {}): Promise<FetchResult> {
  const timeoutMs = options.timeoutMs ?? SEARCH_TIMEOUT_MS;
  const signal = combineSignals(options.signal, timeoutMs);
  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? "GET",
      redirect: "follow",
      headers: {
        "user-agent": SEARCH_USER_AGENT,
        "accept-language": "en-US,en;q=0.9",
        ...options.headers,
      },
      body: options.body,
      signal,
    });
  } catch (err) {
    if (options.signal?.aborted) throw err;
    if (signal.aborted) {
      throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s while contacting ${hostOf(url)}.`, { cause: err });
    }
    throw new Error(`Could not reach ${hostOf(url)}: ${errorMessage(err)}. Check the network connection or firewall.`, {
      cause: err,
    });
  }
  const { text, truncated } = await readCapped(response, options.maxBytes ?? DEFAULT_MAX_BYTES);
  return {
    ok: response.ok,
    status: response.status,
    url: response.url || url,
    contentType: response.headers.get("content-type") ?? "",
    text,
    truncated,
    setCookie: typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [],
  };
}

/** Collapse whitespace to a single line. */
export function cleanText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Keep the first `max` words and attach the marker directly, with no extra wording:
 * `first second third.........`
 */
export function truncateWords(value: string, max = 30): string {
  const words = cleanText(value).split(" ").filter(Boolean);
  if (words.length <= max) return words.join(" ");
  return `${words.slice(0, max).join(" ")}${TRUNCATION_MARKER}`;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./i, "");
  } catch {
    return url;
  }
}

/** Resolve a possibly relative URL against the page URL. Only http(s) URLs survive. */
export function absoluteUrl(href: string | null | undefined, base: string): string | null {
  if (!href) return null;
  const raw = href.trim();
  if (!raw || raw.startsWith("#")) return null;
  if (/^(javascript|mailto|tel|sms|data|blob|about):/i.test(raw)) return null;
  try {
    const url = new URL(raw, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  times: "×",
  divide: "÷",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  sect: "§",
  para: "¶",
  dagger: "†",
  permil: "‰",
  prime: "′",
  Prime: "″",
  larr: "←",
  rarr: "→",
  uarr: "↑",
  darr: "↓",
  harr: "↔",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  plusmn: "±",
  micro: "µ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  zwnj: "",
  zwj: "",
};

/** Decode the HTML entities that appear in scraped text and hrefs. */
export function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => safeCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, decimal: string) => safeCodePoint(Number.parseInt(decimal, 10)))
    .replace(/&([a-z][a-z0-9]+);/gi, (match, name: string) => NAMED_ENTITIES[name] ?? NAMED_ENTITIES[name.toLowerCase()] ?? match);
}

function safeCodePoint(code: number): string {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

export function stripTags(value: string): string {
  return value.replace(/<[^>]*>/g, " ");
}

/** Parse an attribute string into a lowercased map, decoding entities in values. */
export function parseAttributes(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  const pattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    const name = match[1].toLowerCase();
    if (!(name in out)) out[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return out;
}

/** `1234` → `1.2k`, `1234567` → `1.2m`. */
export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`;
  return `${(value / 1_000_000).toFixed(1)}m`;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
