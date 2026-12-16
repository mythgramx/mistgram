import { cleanText, fetchText, hostOf } from "../search/util.ts";
import { markdownToText } from "./extract.ts";
import type { ScrapePage } from "./types.ts";

interface FirecrawlMetadata {
  title?: string;
  description?: string;
  sourceURL?: string;
  url?: string;
  language?: string;
  ogImage?: string;
  links?: unknown;
}

interface FirecrawlDocument {
  markdown?: string;
  metadata?: FirecrawlMetadata;
}

interface FirecrawlResponse {
  success?: boolean;
  id?: string;
  status?: string;
  error?: string;
  data?: FirecrawlDocument | FirecrawlDocument[];
}

function firecrawlBase(): string {
  return (process.env.MISTGRAM_FIRECRAWL_URL ?? "https://api.firecrawl.dev/v2").replace(/\/+$/, "");
}

function parseBody(text: string, status: number): FirecrawlResponse {
  try {
    return JSON.parse(text || "{}") as FirecrawlResponse;
  } catch {
    throw new Error(`Firecrawl returned an unexpected response (${status}).`);
  }
}

function failure(body: FirecrawlResponse, status: number): Error {
  return new Error(`Firecrawl request failed (${status}): ${body.error ?? "check the API key and the URL"}`);
}

function toPage(document: FirecrawlDocument, fallbackUrl: string): ScrapePage {
  const metadata = document.metadata ?? {};
  const url = String(metadata.sourceURL ?? metadata.url ?? fallbackUrl);
  const markdown = String(document.markdown ?? "");
  const links = Array.isArray(metadata.links)
    ? metadata.links.filter((link): link is string => typeof link === "string")
    : [];
  const images = metadata.ogImage ? [metadata.ogImage] : [];
  return {
    url,
    title: cleanText(metadata.title ?? ""),
    description: cleanText(metadata.description ?? ""),
    siteName: hostOf(url),
    language: cleanText(metadata.language ?? ""),
    contentType: "text/html",
    isHtml: true,
    markdown,
    text: markdownToText(markdown),
    links,
    images,
  };
}

const AUTH_HEADERS = (key: string) => ({
  "content-type": "application/json",
  authorization: `Bearer ${key}`,
});

export async function firecrawlScrape(url: string, key: string, signal?: AbortSignal): Promise<ScrapePage> {
  const response = await fetchText(`${firecrawlBase()}/scrape`, {
    method: "POST",
    signal,
    timeoutMs: 90_000,
    headers: AUTH_HEADERS(key),
    body: JSON.stringify({ url, formats: ["markdown"], onlyMainContent: true }),
  });
  const body = parseBody(response.text, response.status);
  if (!response.ok || body.success === false) throw failure(body, response.status);
  const document = Array.isArray(body.data) ? body.data[0] : body.data;
  if (!document) throw new Error("Firecrawl returned no content for this URL.");
  return toPage(document, url);
}

export async function firecrawlCrawl(
  url: string,
  key: string,
  options: { maxPages: number; maxDepth: number },
  signal?: AbortSignal,
): Promise<ScrapePage[]> {
  const started = await fetchText(`${firecrawlBase()}/crawl`, {
    method: "POST",
    signal,
    timeoutMs: 60_000,
    headers: AUTH_HEADERS(key),
    body: JSON.stringify({
      url,
      limit: options.maxPages,
      maxDiscoveryDepth: options.maxDepth,
      sitemap: "skip",
      scrapeOptions: { formats: ["markdown"], onlyMainContent: true },
    }),
  });
  const startBody = parseBody(started.text, started.status);
  if (!started.ok || startBody.success === false) throw failure(startBody, started.status);
  const id = startBody.id;
  if (!id) throw new Error("Firecrawl did not return a crawl id.");

  const deadline = Date.now() + 100_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const statusResponse = await fetchText(`${firecrawlBase()}/crawl/${encodeURIComponent(id)}`, {
      signal,
      timeoutMs: 30_000,
      headers: AUTH_HEADERS(key),
    });
    const statusBody = parseBody(statusResponse.text, statusResponse.status);
    if (!statusResponse.ok) throw failure(statusBody, statusResponse.status);
    if (statusBody.status === "failed") {
      throw new Error(`Firecrawl crawl failed: ${statusBody.error ?? "unknown error"}`);
    }
    if (statusBody.status === "completed") {
      const documents = Array.isArray(statusBody.data) ? statusBody.data : [];
      return documents.slice(0, options.maxPages).map((document) => toPage(document, url));
    }
  }
  throw new Error("Firecrawl crawl timed out after 100 seconds.");
}
