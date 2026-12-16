import type { ScrapeProvider } from "../search/settings.ts";

export type ScrapeFormat = "markdown" | "text" | "json" | "autodetect";

export const SCRAPE_FORMATS: ScrapeFormat[] = ["markdown", "text", "json", "autodetect"];

export interface ScrapePage {
  url: string;
  title: string;
  description: string;
  siteName: string;
  language: string;
  contentType: string;
  isHtml: boolean;
  markdown: string;
  text: string;
  links: string[];
  images: string[];
}

export interface ScrapeFailure {
  url: string;
  error: string;
}

export interface ScrapeResult {
  provider: ScrapeProvider;
  format: ScrapeFormat;
  pages: ScrapePage[];
  failures: ScrapeFailure[];
  note?: string;
}

export interface ScrapeOptions {
  url: string;
  format?: ScrapeFormat;
  crawl?: boolean;
  maxPages?: number;
  maxDepth?: number;
  extractImages?: boolean;
  extractLinks?: boolean;
  signal?: AbortSignal;
  provider?: ScrapeProvider;
  firecrawlKey?: string | null;
}

export const SCRAPE_MAX_PAGES = 10;
export const SCRAPE_MAX_DEPTH = 3;
export const SCRAPE_DEFAULT_PAGES = 6;
export const SCRAPE_DEFAULT_DEPTH = 2;
/** Single pages may be long; crawled pages are clipped so ten of them still fit a model request. */
export const SINGLE_PAGE_CHARS = 40_000;
export const CRAWL_PAGE_CHARS = 12_000;
