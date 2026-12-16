import { absoluteUrl, cleanText, decodeEntities, hostOf, parseAttributes, stripTags } from "../search/util.ts";

export interface ExtractedPage {
  title: string;
  description: string;
  siteName: string;
  language: string;
  canonical: string;
  image: string;
  author: string;
  publishedAt: string;
  markdown: string;
  text: string;
  links: string[];
  images: string[];
}

const PRE_TOKEN = "\u0000pre";

function inlineText(value: string): string {
  return cleanText(decodeEntities(stripTags(value)));
}

function textLength(value: string): number {
  return inlineText(value).length;
}

/** Content of the first `<tag>` element, matched with a depth counter so nesting works. */
function elementContent(html: string, tag: string): string | null {
  const open = new RegExp(`<${tag}\\b[^>]*>`, "i").exec(html);
  if (!open) return null;
  const start = open.index + open[0].length;
  const tokens = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
  tokens.lastIndex = start;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tokens.exec(html))) {
    depth += match[1] === "/" ? -1 : 1;
    if (depth === 0) return html.slice(start, match.index);
  }
  return html.slice(start);
}

/** Prefer the main content region when it carries a meaningful share of the page text. */
function selectContentRoot(html: string): string {
  const body = elementContent(html, "body") ?? html;
  const bodyLength = textLength(body);
  let best = body;
  let bestLength = bodyLength;

  for (const candidate of [elementContent(html, "main"), elementContent(html, "article")]) {
    if (!candidate) continue;
    const length = textLength(candidate);
    if (length >= 200 && length >= bodyLength * 0.25 && length > bestLength) {
      best = candidate;
      bestLength = length;
    }
  }
  return best;
}

function stripNoise(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|canvas|iframe|object|embed|form|nav|footer|aside|header)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(script|style|noscript|template|svg|canvas|iframe|object|embed)\b[^>]*\/?>/gi, " ");
}

function firstSrcset(value: string | undefined): string {
  if (!value) return "";
  const first = value.split(",")[0]?.trim() ?? "";
  return first.split(/\s+/)[0] ?? "";
}

function renderTable(table: string, base: string, mode: "markdown" | "text"): string {
  const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) =>
    [...row[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((cell) => inlineText(cell[1])),
  );
  const filled = rows.filter((row) => row.length > 0);
  if (!filled.length) return "\n\n";

  if (mode === "text") return `\n\n${filled.map((row) => row.join(" | ")).join("\n")}\n\n`;

  const width = Math.max(...filled.map((row) => row.length));
  const lines = filled.map((row) => `| ${[...row, ...Array(width - row.length).fill("")].join(" | ")} |`);
  lines.splice(1, 0, `| ${Array(width).fill("---").join(" | ")} |`);
  return `\n\n${lines.join("\n")}\n\n`;
}

function normalizeText(value: string): string {
  return decodeEntities(value)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/^[ \t]+/gm, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Convert a cleaned HTML fragment into Markdown or plain text. */
function render(html: string, base: string, mode: "markdown" | "text"): string {
  const preBlocks: string[] = [];
  let work = html;

  work = work.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (table) => renderTable(table, base, mode));

  work = work.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_match, inner: string) => {
    const code = decodeEntities(inner.replace(/<[^>]*>/g, "")).replace(/^\n+|\n+$/g, "");
    if (!code.trim()) return " ";
    if (mode === "text") return `\n\n${code}\n\n`;
    preBlocks.push(code);
    return `${PRE_TOKEN}${preBlocks.length - 1}\u0000`;
  });

  work = work.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_match, inner: string) => {
    const code = inlineText(inner);
    return mode === "markdown" ? `\`${code}\`` : code;
  });

  work = work.replace(/<img\b([^>]*)>/gi, (_match, attrs: string) => {
    const parsed = parseAttributes(attrs);
    if (parsed.width === "1" && parsed.height === "1") return "";
    const src = parsed.src || parsed["data-src"] || parsed["data-original"] || firstSrcset(parsed.srcset);
    if (!src || mode === "text") return "";
    const absolute = absoluteUrl(src, base);
    if (!absolute) return "";
    return `![${cleanText(parsed.alt ?? "")}](${absolute})`;
  });

  work = work.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_match, attrs: string, inner: string) => {
    const text = inlineText(inner);
    if (!text) return "";
    const absolute = absoluteUrl(parseAttributes(attrs).href, base);
    if (!absolute) return text;
    return mode === "markdown" ? `[${text}](${absolute})` : text;
  });

  if (mode === "markdown") {
    work = work.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_match, _tag: string, inner: string) => {
      const text = inlineText(inner);
      return text ? `**${text}**` : "";
    });
    work = work.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_match, _tag: string, inner: string) => {
      const text = inlineText(inner);
      return text ? `*${text}*` : "";
    });
  }

  work = work.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_match, level: string, inner: string) => {
    const text = inlineText(inner);
    if (!text) return "";
    return mode === "markdown" ? `\n\n${"#".repeat(Number(level))} ${text}\n\n` : `\n\n${text}\n\n`;
  });

  work = work.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_match, inner: string) => {
    let index = 0;
    const items = inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_item, content: string) => {
      index += 1;
      const text = inlineText(content);
      if (!text) return "";
      return mode === "markdown" ? `${index}. ${text}\n` : `${text}\n`;
    });
    return items.trim() ? `\n\n${items.trim()}\n\n` : "";
  });

  work = work.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_match, inner: string) => {
    const text = inlineText(inner);
    if (!text) return "";
    return mode === "markdown" ? `\n- ${text}` : `\n${text}`;
  });

  work = work.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_match, inner: string) => {
    const text = inlineText(inner);
    if (!text) return "";
    return mode === "markdown" ? `\n\n> ${text}\n\n` : `\n\n${text}\n\n`;
  });

  work = work.replace(/<hr\b[^>]*>/gi, mode === "markdown" ? "\n\n---\n\n" : "\n\n");
  work = work.replace(/<br\b[^>]*>/gi, "\n");

  work = work.replace(
    /<\/(p|div|section|article|main|header|footer|aside|nav|figure|figcaption|dl|dt|dd|fieldset|details|summary|tr|table|ul|ol|address|h[1-6])>/gi,
    "\n\n",
  );
  work = stripTags(work);

  work = normalizeText(work);
  work = work.replace(
    new RegExp(`\\s*${PRE_TOKEN}(\\d+)\\u0000\\s*`, "g"),
    (_match, index: string) => `\n\n\`\`\`\n${preBlocks[Number(index)] ?? ""}\n\`\`\`\n\n`,
  );
  return work.replace(/\n{3,}/g, "\n\n").trim();
}

function metaMap(html: string): Map<string, string> {
  const map = new Map<string, string>();
  const pattern = /<meta\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html))) {
    const attrs = parseAttributes(match[1]);
    const key = (attrs.name || attrs.property || "").toLowerCase();
    if (key && attrs.content && !map.has(key)) map.set(key, attrs.content);
  }
  return map;
}

function extractLinks(html: string, base: string, limit: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(/<a\b([^>]*)>/gi)) {
    const absolute = absoluteUrl(parseAttributes(match[1]).href, base);
    if (!absolute || seen.has(absolute)) continue;
    seen.add(absolute);
    out.push(absolute);
    if (out.length >= limit) break;
  }
  return out;
}

function extractImages(html: string, base: string, limit: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(/<img\b([^>]*)>/gi)) {
    const attrs = parseAttributes(match[1]);
    const src = attrs.src || attrs["data-src"] || attrs["data-original"] || firstSrcset(attrs.srcset);
    const absolute = absoluteUrl(src, base);
    if (!absolute || seen.has(absolute)) continue;
    seen.add(absolute);
    out.push(absolute);
    if (out.length >= limit) break;
  }
  return out;
}

export interface ExtractOptions {
  maxLinks?: number;
  maxImages?: number;
}

/** Turn an HTML document into Markdown, text, metadata, links and image URLs. */
export function extractPage(html: string, pageUrl: string, options: ExtractOptions = {}): ExtractedPage {
  const meta = metaMap(html);
  const htmlTag = /<html\b([^>]*)>/i.exec(html);
  const canonicalTag = /<link\b[^>]*rel=["'][^"']*canonical[^"']*["'][^>]*>/i.exec(html);
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";

  const root = stripNoise(selectContentRoot(html));

  return {
    title: cleanText(decodeEntities(meta.get("og:title") ?? meta.get("twitter:title") ?? stripTags(titleTag))),
    description: cleanText(
      decodeEntities(meta.get("og:description") ?? meta.get("description") ?? meta.get("twitter:description") ?? ""),
    ),
    siteName: cleanText(decodeEntities(meta.get("og:site_name") ?? "")) || hostOf(pageUrl),
    language: cleanText(parseAttributes(htmlTag?.[1] ?? "").lang ?? meta.get("language") ?? ""),
    canonical: absoluteUrl(parseAttributes(canonicalTag?.[0] ?? "").href, pageUrl) ?? pageUrl,
    image: absoluteUrl(meta.get("og:image") ?? meta.get("twitter:image"), pageUrl) ?? "",
    author: cleanText(decodeEntities(meta.get("author") ?? meta.get("article:author") ?? "")),
    publishedAt: cleanText(
      decodeEntities(meta.get("article:published_time") ?? meta.get("date") ?? meta.get("og:updated_time") ?? ""),
    ),
    markdown: render(root, pageUrl, "markdown"),
    text: render(root, pageUrl, "text"),
    links: extractLinks(root, pageUrl, options.maxLinks ?? 200),
    images: extractImages(root, pageUrl, options.maxImages ?? 100),
  };
}

/** Strip Markdown syntax so a scraped page can be returned as plain text. */
export function markdownToText(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n([\s\S]*?)```/g, (_match, code: string) => code)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/[*_~`]+/g, "")
    .replace(/^---$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
