import type { ImageResult, WebResult } from "./types.ts";
import { absoluteUrl, cleanText, decodeEntities, fetchText, hostOf, parseAttributes, stripTags } from "./util.ts";

/**
 * Keyless Bing fallback. DuckDuckGo answers datacenter and shared addresses with an image captcha,
 * so a keyless search has to survive that: Bing's HTML results stay parseable without a key.
 */
function webEndpoint(): string {
  return process.env.MISTGRAM_BING_URL ?? "https://www.bing.com/search";
}

function imagesEndpoint(): string {
  return process.env.MISTGRAM_BING_IMAGES_URL ?? "https://www.bing.com/images/search";
}

const BROWSER_HEADERS = {
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
  "cache-control": "no-cache",
  pragma: "no-cache",
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "upgrade-insecure-requests": "1",
};

export class BingBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BingBlockedError";
  }
}

function looksBlocked(text: string, status: number): boolean {
  if (status === 403 || status === 429) return true;
  return /captcha|unusual traffic|verify you are (a )?human|enable javascript and cookies to continue/i.test(text);
}

/**
 * Bing wraps outbound links as `https://www.bing.com/ck/a?...&u=a1<base64url>&ntb=1`.
 * The payload is the target URL with an `a1` prefix.
 */
function unwrapHref(href: string): string {
  const raw = decodeEntities(href).trim();
  if (!raw) return "";
  const wrapped = /[?&]u=a1([A-Za-z0-9_\-=]+)/.exec(raw);
  if (wrapped) {
    const decoded = Buffer.from(wrapped[1], "base64url").toString("utf8");
    return absoluteUrl(decoded, "https://www.bing.com") ?? "";
  }
  const url = absoluteUrl(raw, "https://www.bing.com");
  if (!url) return "";
  return /(^|\.)bing\.com$/i.test(hostOf(url)) ? "" : url;
}

/** Bing appends a "Read more" link to snippets; it carries no meaning for the model. */
function innerText(inner: string): string {
  return cleanText(decodeEntities(stripTags(inner)))
    .replace(/\s*(?:\.\.\.|…)?\s*Read more$/i, "")
    .trim();
}

function firstMatch(source: string, pattern: RegExp): string | null {
  const match = pattern.exec(source);
  return match ? match[1] : null;
}

/** `li.b_algo` blocks are flat, so splitting on the opening tag avoids a full HTML parser. */
function resultBlocks(html: string): string[] {
  const blocks: string[] = [];
  const marker = /<li\b[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>/gi;
  const starts: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = marker.exec(html))) starts.push(match.index);
  for (let index = 0; index < starts.length; index += 1) {
    const end = index + 1 < starts.length ? starts[index + 1] : Math.min(html.length, starts[index] + 8000);
    blocks.push(html.slice(starts[index], end));
  }
  return blocks;
}

function parseWebResults(html: string, limit: number): WebResult[] {
  const results: WebResult[] = [];
  for (const block of resultBlocks(html)) {
    if (results.length >= limit) break;
    const anchor = /<h2\b[^>]*>([\s\S]*?)<\/h2>/i.exec(block);
    if (!anchor) continue;
    const link = /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(anchor[1]);
    if (!link) continue;
    const attrs = parseAttributes(link[1]);
    const url = unwrapHref(attrs.href ?? "");
    const title = innerText(link[2]);
    if (!url || !title) continue;

    const snippet =
      firstMatch(block, /<p\b[^>]*class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i) ??
      firstMatch(block, /<div\b[^>]*class="[^"]*b_caption[^"]*"[^>]*>[\s\S]*?<p\b[^>]*>([\s\S]*?)<\/p>/i) ??
      firstMatch(block, /<cite\b[^>]*>([\s\S]*?)<\/cite>/i) ??
      "";

    results.push({ title, url, description: innerText(snippet) });
  }
  return results;
}

export async function bingWebSearch(query: string, limit: number, signal?: AbortSignal): Promise<WebResult[]> {
  const url = `${webEndpoint()}?q=${encodeURIComponent(query)}&form=QBLH&setlang=en`;
  const response = await fetchText(url, { signal, timeoutMs: 30_000, headers: BROWSER_HEADERS });
  if (looksBlocked(response.text, response.status)) {
    throw new BingBlockedError(`Bing refused the search (${response.status || "no response"}).`);
  }
  if (!response.ok) throw new Error(`Bing returned HTTP ${response.status}.`);
  return parseWebResults(response.text, limit);
}

interface BingImage {
  murl?: string;
  purl?: string;
  t?: string;
}

function parseImageResults(html: string, limit: number): ImageResult[] {
  const results: ImageResult[] = [];
  const marker = /<[a-z]+\b([^>]*class="[^"]*\biusc\b[^"]*"[^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(html)) && results.length < limit) {
    const attrs = parseAttributes(match[1]);
    const raw = attrs.m;
    if (!raw) continue;
    let payload: BingImage;
    try {
      payload = JSON.parse(raw) as BingImage;
    } catch {
      continue;
    }
    const imageUrl = absoluteUrl(payload.murl, "https://www.bing.com");
    if (!imageUrl) continue;
    const sourceUrl = absoluteUrl(payload.purl, "https://www.bing.com");
    results.push({
      name: hostOf(sourceUrl ?? imageUrl),
      imageUrl,
      sourceUrl,
      description: cleanText(payload.t ?? ""),
    });
  }
  return results;
}

export async function bingImageSearch(query: string, limit: number, signal?: AbortSignal): Promise<ImageResult[]> {
  const url = `${imagesEndpoint()}?q=${encodeURIComponent(query)}&first=1&form=HDRSC2`;
  const response = await fetchText(url, { signal, timeoutMs: 30_000, headers: BROWSER_HEADERS });
  if (looksBlocked(response.text, response.status)) {
    throw new BingBlockedError(`Bing refused the image search (${response.status || "no response"}).`);
  }
  if (!response.ok) throw new Error(`Bing returned HTTP ${response.status}.`);
  return parseImageResults(response.text, limit);
}

/** Note attached when the keyless DuckDuckGo attempt failed and Bing answered instead. */
export function fallbackNote(kind: "search" | "image search", reason: string): string {
  return `DuckDuckGo could not answer (${reason}), so Bing handled this ${kind}. Add a Tavily, Exa or SerpAPI key in Settings → Search to use a search API instead.`;
}
