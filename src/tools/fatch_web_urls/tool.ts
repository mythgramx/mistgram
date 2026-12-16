import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { fetchWebUrls, type ScrapeFormat, type ScrapePage, type ScrapeResult } from "../../scrape/index.ts";
import { CRAWL_PAGE_CHARS, SINGLE_PAGE_CHARS } from "../../scrape/types.ts";
import { errorMessage } from "../../search/util.ts";

export const schema = z.object({
  url: z.string().describe("The URL to fetch or scrape."),
  format: z
    .enum(["markdown", "text", "json", "autodetect"])
    .default("markdown")
    .describe("Output format for the extracted content."),
  crawl: z.boolean().default(false).describe("When true, crawl linked pages on the same site."),
  maxPages: z
    .number()
    .int()
    .min(1)
    .max(10)
    .default(6)
    .describe("Maximum pages to fetch when crawling; ignored unless crawl is true."),
  maxDepth: z
    .number()
    .int()
    .min(1)
    .max(3)
    .default(2)
    .describe("Maximum link depth when crawling; ignored unless crawl is true."),
  extractImages: z.boolean().default(true).describe("Include extracted image URLs in the result for HTML pages."),
  extractLinks: z.boolean().default(true).describe("Include extracted link URLs in the result for HTML pages."),
});

const PROVIDER_LABELS = { builtin: "built-in scraper", firecrawl: "Firecrawl" } as const;

function clip(content: string, limit: number): string {
  const trimmed = content.trim();
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, limit).trimEnd()}\n\n[content truncated at ${limit.toLocaleString("en-US")} characters]`;
}

function pageContent(page: ScrapePage, format: ScrapeFormat): string {
  if (format === "text") return page.text;
  if (format === "autodetect") {
    const type = page.contentType.toLowerCase();
    if (type.includes("json")) return page.text;
    if (type.startsWith("text/") && !type.includes("html")) return page.text;
    return page.markdown;
  }
  return page.markdown;
}

function pageHeader(page: ScrapePage, includeType: boolean): string[] {
  const lines = [`Title: ${page.title || "(untitled)"}`, `URL: ${page.url}`];
  if (page.description) lines.push(`Description: ${page.description}`);
  if (page.siteName) lines.push(`Site: ${page.siteName}`);
  if (page.language) lines.push(`Language: ${page.language}`);
  if (includeType && page.contentType) lines.push(`Type: ${page.contentType}`);
  return lines;
}

function linkSection(label: string, values: string[], limit: number): string[] {
  if (!values.length) return [];
  const shown = values.slice(0, limit);
  const lines = ["", `${label} (${values.length}):`, ...shown.map((value) => `- ${value}`)];
  if (values.length > shown.length) lines.push(`- and ${values.length - shown.length} more`);
  return lines;
}

function renderJson(result: ScrapeResult, links: boolean, images: boolean): string {
  return JSON.stringify(
    {
      provider: result.provider,
      format: result.format,
      pages: result.pages.map((page) => ({
        url: page.url,
        title: page.title,
        description: page.description,
        siteName: page.siteName,
        language: page.language,
        contentType: page.contentType,
        content: pageContent(page, result.format === "json" ? "autodetect" : result.format),
        ...(links ? { links: page.links } : {}),
        ...(images ? { images: page.images } : {}),
      })),
      failures: result.failures,
    },
    null,
    2,
  );
}

function renderSingle(result: ScrapeResult, page: ScrapePage, links: boolean, images: boolean): string {
  const content = clip(pageContent(page, result.format), SINGLE_PAGE_CHARS);
  const lines = [...pageHeader(page, true), "---", content || "(no readable content)", "---"];
  if (links) lines.push(...linkSection("Links", page.links, 200));
  if (images) lines.push(...linkSection("Images", page.images, 100));
  if (result.note) lines.push("", result.note);
  return lines.join("\n").trimEnd();
}

function renderCrawl(result: ScrapeResult, links: boolean, images: boolean, maxPages: number, maxDepth: number): string {
  const lines = [
    `Crawled ${result.pages.length} page${result.pages.length === 1 ? "" : "s"} from ${result.pages[0]?.url ?? "the start URL"} (${PROVIDER_LABELS[result.provider]}, depth ${maxDepth}, limit ${maxPages}):`,
  ];

  result.pages.forEach((page, index) => {
    lines.push("", `## ${index + 1}. ${page.url}`);
    lines.push(...pageHeader(page, false));
    lines.push("---", clip(pageContent(page, result.format), CRAWL_PAGE_CHARS) || "(no readable content)");
    if (links) lines.push(...linkSection("Links", page.links, 40));
    if (images) lines.push(...linkSection("Images", page.images, 20));
  });

  if (result.failures.length) {
    lines.push("", `Pages that failed (${result.failures.length}):`);
    for (const failure of result.failures) lines.push(`- ${failure.url}: ${failure.error}`);
  }
  if (result.note) lines.push("", result.note);
  return lines.join("\n").trimEnd();
}

export const fatchWebUrlsTool = defineTool({
  name: "fatch_web_urls",
  description:
    "Fetch and extract clean content from a URL — a single page or a full site crawl. Returns Markdown, text, JSON, or auto-detected content plus page metadata, links, and images. Set crawl=true to fetch linked pages on the same site, bounded by maxPages and maxDepth.",
  schema,
  readOnly: true,
  async execute(args, ctx) {
    const url = args.url.trim();
    if (!url) return fail("url is required");

    try {
      const result = await fetchWebUrls({
        url,
        format: args.format,
        crawl: args.crawl,
        maxPages: args.maxPages,
        maxDepth: args.maxDepth,
        extractImages: args.extractImages,
        extractLinks: args.extractLinks,
        signal: ctx.signal,
      });

      if (!result.pages.length) {
        const failures = result.failures.map((failure) => `${failure.url}: ${failure.error}`).join("\n");
        return fail(`fatch_web_urls could not read ${url}.${failures ? `\n${failures}` : ""}`);
      }

      if (result.format === "json") {
        return ok(renderJson(result, args.extractLinks, args.extractImages));
      }
      if (!args.crawl) {
        return ok(renderSingle(result, result.pages[0], args.extractLinks, args.extractImages));
      }
      return ok(renderCrawl(result, args.extractLinks, args.extractImages, args.maxPages, args.maxDepth));
    } catch (err) {
      return fail(`fatch_web_urls failed: ${errorMessage(err)}`);
    }
  },
});
