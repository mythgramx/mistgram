import { sleep } from "../util/async.ts";
import type { ImageResult, WebResult } from "./types.ts";
import {
  absoluteUrl,
  cleanText,
  decodeEntities,
  errorMessage,
  fetchText,
  hostOf,
  parseAttributes,
  stripTags,
  type FetchResult,
} from "./util.ts";

/**
 * Keyless DuckDuckGo search. The HTML endpoint answers a POSTed form; the lite endpoint is the
 * fallback when the main markup changes or the page comes back empty.
 */
function htmlEndpoint(): string {
  return process.env.MISTGRAM_DDG_HTML_URL ?? "https://html.duckduckgo.com/html/";
}

function liteEndpoint(): string {
  return process.env.MISTGRAM_DDG_LITE_URL ?? "https://lite.duckduckgo.com/lite/";
}

function homeEndpoint(): string {
  return process.env.MISTGRAM_DDG_HOME_URL ?? "https://duckduckgo.com/";
}

function imagesPageEndpoint(): string {
  return process.env.MISTGRAM_DDG_IMAGES_URL ?? "https://duckduckgo.com/";
}

function imagesJsonEndpoint(): string {
  return process.env.MISTGRAM_DDG_IJS_URL ?? "https://duckduckgo.com/i.js";
}

interface Anchor {
  attrs: Record<string, string>;
  inner: string;
  start: number;
  end: number;
}

function anchors(html: string): Anchor[] {
  const out: Anchor[] = [];
  const pattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html))) {
    out.push({
      attrs: parseAttributes(match[1]),
      inner: match[2],
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return out;
}

interface Cell {
  inner: string;
  start: number;
}

function cells(html: string, className: string): Cell[] {
  const out: Cell[] = [];
  const pattern = new RegExp(`<t[dh]\\b[^>]*class="[^"]*${className}[^"]*"[^>]*>([\\s\\S]*?)</t[dh]>`, "gi");
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html))) {
    out.push({ inner: match[1], start: match.index });
  }
  return out;
}

/** DuckDuckGo wraps outbound links in `/l/?uddg=<encoded>` (ads use `y.js?...u3=`). */
function unwrapHref(href: string): string {
  const raw = decodeEntities(href).trim();
  if (!raw) return "";
  const candidate = raw.startsWith("//") ? `https:${raw}` : raw;
  try {
    const url = new URL(candidate, "https://duckduckgo.com");
    const target = url.searchParams.get("uddg") ?? url.searchParams.get("u3");
    if (target) return decodeURIComponent(target);
    if (/(^|\.)duckduckgo\.com$/i.test(url.hostname) && /^\/(y\.js|l\/)/.test(url.pathname)) return "";
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.toString();
  } catch {
    return "";
  }
}

function innerText(inner: string): string {
  return cleanText(decodeEntities(stripTags(inner)));
}

export class DuckDuckGoBlockedError extends Error {
  /** Short form used in the fallback note, for example `captcha challenge`. */
  readonly reason: string;

  constructor(message: string, reason = "the request was rejected") {
    super(message);
    this.name = "DuckDuckGoBlockedError";
    this.reason = reason;
  }
}

/**
 * DuckDuckGo answers flagged addresses with an image captcha instead of results: HTTP 202 plus
 * `anomaly-modal` markup on the html and lite endpoints, HTTP 403 on the POST form.
 */
function looksBlocked(html: string, status = 200): boolean {
  if (status === 202 || status === 403 || status === 429) return true;
  return /anomaly-modal|challenge-form|challenge-submit|bots use DuckDuckGo|unusual traffic|If this error persists/i.test(
    html,
  );
}

/** A real "nothing matched" page, as opposed to a page that never ran the query. */
function noResultsPage(html: string): boolean {
  return /class="[^"]*no-results|No results\./i.test(html);
}

function parseHtmlResults(html: string, limit: number): WebResult[] {
  const all = anchors(html);
  const titles = all.filter((anchor) => (anchor.attrs.class ?? "").includes("result__a"));
  const snippets = all.filter((anchor) => (anchor.attrs.class ?? "").includes("result__snippet"));
  const displayUrls = all.filter((anchor) => (anchor.attrs.class ?? "").includes("result__url"));
  const results: WebResult[] = [];
  let snippetIndex = 0;
  let displayIndex = 0;

  for (let index = 0; index < titles.length && results.length < limit; index += 1) {
    const title = titles[index];
    const nextStart = titles[index + 1]?.start ?? Number.POSITIVE_INFINITY;
    const url = unwrapHref(title.attrs.href ?? "");
    const text = innerText(title.inner);
    if (!url || !text) continue;

    while (snippetIndex < snippets.length && snippets[snippetIndex].start < title.end) snippetIndex += 1;
    const snippet = snippetIndex < snippets.length && snippets[snippetIndex].start < nextStart ? snippets[snippetIndex] : null;

    while (displayIndex < displayUrls.length && displayUrls[displayIndex].start < title.end) displayIndex += 1;
    const display =
      displayIndex < displayUrls.length && displayUrls[displayIndex].start < nextStart
        ? innerText(displayUrls[displayIndex].inner)
        : "";

    results.push({
      title: text,
      url,
      description: snippet ? innerText(snippet.inner) : display,
    });
  }
  return results;
}

function parseLiteResults(html: string, limit: number): WebResult[] {
  const links = anchors(html).filter((anchor) => (anchor.attrs.class ?? "").includes("result-link"));
  const snippets = cells(html, "result-snippet");
  const names = cells(html, "link-text");
  const results: WebResult[] = [];
  let snippetIndex = 0;
  let nameIndex = 0;

  for (let index = 0; index < links.length && results.length < limit; index += 1) {
    const link = links[index];
    const nextStart = links[index + 1]?.start ?? Number.POSITIVE_INFINITY;
    const url = unwrapHref(link.attrs.href ?? "");
    const text = innerText(link.inner);
    if (!url || !text) continue;

    while (snippetIndex < snippets.length && snippets[snippetIndex].start < link.end) snippetIndex += 1;
    const snippet = snippetIndex < snippets.length && snippets[snippetIndex].start < nextStart ? snippets[snippetIndex] : null;

    while (nameIndex < names.length && names[nameIndex].start < link.end) nameIndex += 1;
    const name = nameIndex < names.length && names[nameIndex].start < nextStart ? innerText(names[nameIndex].inner) : "";

    results.push({
      title: text,
      url,
      description: snippet ? innerText(snippet.inner) : name,
    });
  }
  return results;
}

const COOKIE_TTL_MS = 15 * 60 * 1000;
let cookieCache: { value: string; at: number } | null = null;

function browserHeaders(cookie: string, body: boolean): Record<string, string> {
  return {
    accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "accept-language": "en-US,en;q=0.9",
    "cache-control": "no-cache",
    pragma: "no-cache",
    origin: "https://duckduckgo.com",
    referer: "https://duckduckgo.com/",
    "sec-fetch-dest": "document",
    "sec-fetch-mode": "navigate",
    "sec-fetch-site": "same-site",
    "upgrade-insecure-requests": "1",
    ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    ...(cookie ? { cookie } : {}),
  };
}

/** The search endpoints expect the cookies a real browser picks up from the homepage. */
async function ddgCookies(signal: AbortSignal | undefined, refresh: boolean): Promise<string> {
  if (!refresh && cookieCache && Date.now() - cookieCache.at < COOKIE_TTL_MS) return cookieCache.value;
  try {
    const response = await fetchText(homeEndpoint(), { signal, timeoutMs: 15_000, headers: browserHeaders("", false) });
    const value = response.setCookie
      .map((raw) => raw.split(";")[0]?.trim() ?? "")
      .filter(Boolean)
      .join("; ");
    cookieCache = { value, at: Date.now() };
    return value;
  } catch {
    cookieCache = { value: "", at: Date.now() };
    return "";
  }
}

async function ddgRequest(
  url: string,
  init: { method?: string; body?: string; referer?: string },
  cookie: string,
  signal?: AbortSignal,
): Promise<FetchResult> {
  return fetchText(url, {
    method: init.method,
    body: init.body,
    signal,
    timeoutMs: 30_000,
    headers: { ...browserHeaders(cookie, Boolean(init.body)), ...(init.referer ? { referer: init.referer } : {}) },
  });
}

function blockedError(): DuckDuckGoBlockedError {
  return new DuckDuckGoBlockedError(
    "DuckDuckGo blocked this search as automated traffic (captcha challenge). Add a Tavily, Exa or SerpAPI key in Settings → Search to use a search API.",
    "captcha challenge on automated traffic",
  );
}

export async function duckduckgoWebSearch(query: string, limit: number, signal?: AbortSignal): Promise<WebResult[]> {
  const body = new URLSearchParams({ q: query, kl: "us-en", t: "h_", ia: "web" }).toString();
  const cookie = await ddgCookies(signal, false);

  // A captcha is not transient for this address, so it ends the attempt instead of being retried.
  let blocked = false;
  let failure = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) await sleep(700);
    let response: FetchResult;
    try {
      response = await ddgRequest(htmlEndpoint(), { method: "POST", body }, attempt > 0 ? await ddgCookies(signal, true) : cookie, signal);
    } catch (err) {
      failure = errorMessage(err);
      continue;
    }
    if (looksBlocked(response.text, response.status)) {
      blocked = true;
      break;
    }
    const results = parseHtmlResults(response.text, limit);
    if (results.length) return results;
    if (noResultsPage(response.text)) return [];
    break;
  }
  if (blocked) throw blockedError();

  const liteCookie = await ddgCookies(signal, false);
  try {
    const lite = await ddgRequest(`${liteEndpoint()}?${body}`, { referer: htmlEndpoint() }, liteCookie, signal);
    if (!looksBlocked(lite.text, lite.status)) {
      const results = parseLiteResults(lite.text, limit);
      if (results.length) return results;
      if (noResultsPage(lite.text)) return [];
    } else {
      blocked = true;
    }
  } catch (err) {
    failure = errorMessage(err);
  }
  if (blocked) throw blockedError();
  throw new DuckDuckGoBlockedError(
    `DuckDuckGo returned no usable results${failure ? `: ${failure}` : "."}`,
    "no usable results",
  );
}

interface DdgImage {
  title?: string;
  image?: string;
  url?: string;
  thumbnail?: string;
  source?: string;
}

function extractVqd(html: string): string | null {
  const patterns = [/vqd=["']?([\d-]+)/i, /vqd=([\d-]+)&/i, /"vqd":"([\d-]+)"/i];
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match) return match[1];
  }
  return null;
}

export async function duckduckgoImageSearch(query: string, limit: number, signal?: AbortSignal): Promise<ImageResult[]> {
  const encoded = encodeURIComponent(query);
  const cookie = await ddgCookies(signal, false);
  const page = await ddgRequest(`${imagesPageEndpoint()}?q=${encoded}&iax=images&ia=images`, {}, cookie, signal);

  let vqd = looksBlocked(page.text, page.status) ? null : extractVqd(page.text);
  if (!vqd) {
    const fallback = await ddgRequest(`${htmlEndpoint()}?q=${encoded}`, { referer: imagesPageEndpoint() }, cookie, signal);
    vqd = looksBlocked(fallback.text, fallback.status) ? null : extractVqd(fallback.text);
  }
  if (!vqd) throw blockedError();

  const json = await ddgRequest(
    `${imagesJsonEndpoint()}?l=us-en&o=json&q=${encoded}&vqd=${encodeURIComponent(vqd)}&f=,,,&p=1`,
    { referer: `${imagesPageEndpoint()}?q=${encoded}&iax=images&ia=images` },
    cookie,
    signal,
  );
  if (looksBlocked(json.text, json.status)) throw blockedError();
  if (!json.ok) throw new Error(`DuckDuckGo image search failed (${json.status}).`);

  let parsed: { results?: DdgImage[] };
  try {
    parsed = JSON.parse(json.text) as { results?: DdgImage[] };
  } catch {
    throw new Error("DuckDuckGo returned an unexpected image response.");
  }

  const results: ImageResult[] = [];
  for (const item of parsed.results ?? []) {
    if (results.length >= limit) break;
    const imageUrl = absoluteUrl(item.image, "https://duckduckgo.com");
    if (!imageUrl) continue;
    const sourceUrl = absoluteUrl(item.url, "https://duckduckgo.com");
    results.push({
      name: cleanText(item.source ?? "") || hostOf(sourceUrl ?? imageUrl),
      imageUrl,
      sourceUrl,
      description: cleanText(item.title ?? ""),
    });
  }
  return results;
}
