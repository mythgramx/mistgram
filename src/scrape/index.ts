import { loadSearchSettings, type ScrapeProvider } from "../search/settings.ts";
import { combineSignals, errorMessage, fetchText, SEARCH_TIMEOUT_MS } from "../search/util.ts";
import { extractPage } from "./extract.ts";
import { firecrawlCrawl, firecrawlScrape } from "./firecrawl.ts";
import {
  SCRAPE_DEFAULT_DEPTH,
  SCRAPE_DEFAULT_PAGES,
  SCRAPE_FORMATS,
  SCRAPE_MAX_DEPTH,
  SCRAPE_MAX_PAGES,
  type ScrapeFailure,
  type ScrapeFormat,
  type ScrapeOptions,
  type ScrapePage,
  type ScrapeResult,
} from "./types.ts";

export { markdownToText } from "./extract.ts";
export * from "./types.ts";

const BINARY_CONTENT = /^(image\/|audio\/|video\/|font\/|application\/(pdf|zip|gzip|x-tar|octet-stream|x-7z-compressed|vnd\.rar|vnd\.ms-|vnd\.openxmlformats))/i;

/** Asset extensions are never crawled: the tool extracts pages, not files. */
const SKIP_EXTENSION =
  /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|heic|mp4|m4v|mov|webm|ogv|avi|mkv|mp3|wav|ogg|oga|flac|aac|opus|pdf|zip|tar|gz|tgz|7z|rar|css|js|mjs|cjs|json|xml|rss|atom|woff2?|ttf|otf|eot|exe|dmg|apk|iso)$/i;

export function normalizeScrapeFormat(value: unknown): ScrapeFormat {
  return SCRAPE_FORMATS.includes(value as ScrapeFormat) ? (value as ScrapeFormat) : "markdown";
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.trunc(parsed), min), max);
}

function prettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function normalizeStartUrl(raw: string): string {
  const trimmed = raw.trim();
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const url = new URL(withScheme);
  url.hash = "";
  return url.toString();
}

async function fetchBuiltinPage(url: string, signal: AbortSignal): Promise<ScrapePage> {
  const response = await fetchText(url, {
    signal,
    timeoutMs: 30_000,
    headers: { accept: "text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5" },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);

  const contentType = response.contentType;
  if (BINARY_CONTENT.test(contentType)) {
    throw new Error(`“${contentType || "binary"}” cannot be extracted — only HTML, JSON, and text pages can be read.`);
  }

  const isJson = /(application|text)\/(ld\+)?json/i.test(contentType);
  const isText = !isJson && /^(text\/|application\/(xml|x-yaml|yaml|toml|x-sh))/i.test(contentType);
  const isHtml =
    /html|xhtml/i.test(contentType) || (!isJson && !isText && /<!doctype html|<html|<body/i.test(response.text.slice(0, 2000)));

  if (isHtml) {
    const extracted = extractPage(response.text, response.url || url);
    return {
      url: response.url || url,
      title: extracted.title,
      description: extracted.description,
      siteName: extracted.siteName,
      language: extracted.language,
      contentType: contentType || "text/html",
      isHtml: true,
      markdown: extracted.markdown,
      text: extracted.text,
      links: extracted.links,
      images: extracted.images,
    };
  }

  const raw = isJson ? prettyJson(response.text) : response.text.trim();
  return {
    url: response.url || url,
    title: "",
    description: "",
    siteName: "",
    language: "",
    contentType: contentType || (isJson ? "application/json" : "text/plain"),
    isHtml: false,
    markdown: raw,
    text: raw,
    links: [],
    images: [],
  };
}

function crawlableUrl(link: string, origin: string): string | null {
  try {
    const url = new URL(link);
    if (url.origin !== origin) return null;
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (SKIP_EXTENSION.test(url.pathname)) return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

async function builtinCrawl(
  startUrl: string,
  options: { maxPages: number; maxDepth: number },
  signal: AbortSignal,
): Promise<{ pages: ScrapePage[]; failures: ScrapeFailure[] }> {
  const origin = new URL(startUrl).origin;
  const queue: { url: string; depth: number }[] = [{ url: startUrl, depth: 0 }];
  const seen = new Set([startUrl]);
  const pages: ScrapePage[] = [];
  const failures: ScrapeFailure[] = [];

  while (queue.length && pages.length < options.maxPages) {
    const next = queue.shift();
    if (!next) break;
    let page: ScrapePage;
    try {
      page = await fetchBuiltinPage(next.url, signal);
    } catch (err) {
      failures.push({ url: next.url, error: errorMessage(err) });
      continue;
    }
    pages.push(page);
    if (next.depth >= options.maxDepth || !page.isHtml) continue;

    for (const link of page.links) {
      if (pages.length + queue.length >= options.maxPages * 4) break;
      const target = crawlableUrl(link, origin);
      if (!target || seen.has(target)) continue;
      seen.add(target);
      queue.push({ url: target, depth: next.depth + 1 });
    }
  }
  return { pages, failures };
}

/**
 * Fetch one page or crawl a site with the configured provider. The built-in scraper is the default;
 * Firecrawl takes over when the user selects it and stores an API key.
 */
export async function fetchWebUrls(options: ScrapeOptions): Promise<ScrapeResult> {
  const settings = await loadSearchSettings();
  const provider: ScrapeProvider = options.provider ?? settings.scrapeProvider;
  const format = normalizeScrapeFormat(options.format);
  const maxPages = clampInt(options.maxPages, 1, SCRAPE_MAX_PAGES, SCRAPE_DEFAULT_PAGES);
  const maxDepth = clampInt(options.maxDepth, 1, SCRAPE_MAX_DEPTH, SCRAPE_DEFAULT_DEPTH);
  const signal = combineSignals(options.signal, SEARCH_TIMEOUT_MS);
  const startUrl = normalizeStartUrl(options.url);

  if (provider === "firecrawl") {
    const key = options.firecrawlKey ?? settings.keys.firecrawl;
    if (!key) {
      throw new Error(
        "Firecrawl is selected for page scraping but no API key is configured. Add one in Settings → Search, or switch to the built-in scraper.",
      );
    }
    if (options.crawl) {
      const pages = await firecrawlCrawl(startUrl, key, { maxPages, maxDepth }, signal);
      return { provider, format, pages, failures: [] };
    }
    return { provider, format, pages: [await firecrawlScrape(startUrl, key, signal)], failures: [] };
  }

  if (options.crawl) {
    const { pages, failures } = await builtinCrawl(startUrl, { maxPages, maxDepth }, signal);
    return { provider, format, pages, failures };
  }
  return { provider, format, pages: [await fetchBuiltinPage(startUrl, signal)], failures: [] };
}
