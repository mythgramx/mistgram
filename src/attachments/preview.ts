import { open, readFile } from "node:fs/promises";
import { extname } from "node:path";
import { attachmentMime, isAttachedText, type AttachedFileRecord } from "./index.ts";
import { decodeXmlText, parseZipEntries, readZipEntry, readZipText, xmlTextNodes, zipEntryMap } from "./zip.ts";

const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;

export type AttachedPreviewKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "html"
  | "markdown"
  | "csv"
  | "excel"
  | "text"
  | "code"
  | "zip"
  | "pptx"
  | "unsupported";

export interface AttachedSheet {
  name: string;
  rows: string[][];
}

export interface AttachedZipEntry {
  name: string;
  size: number;
  directory: boolean;
}

export interface AttachedSlide {
  number: number;
  texts: string[];
}

export interface AttachedPreview {
  file: AttachedFileRecord;
  kind: AttachedPreviewKind;
  mime: string;
  /** True when the UI may show a raw-content toggle. */
  raw: boolean;
  language?: string;
  content?: string;
  sheets?: AttachedSheet[];
  entries?: AttachedZipEntry[];
  slides?: AttachedSlide[];
  note?: string;
}

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".ico", ".svg", ".heic", ".heif"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".m4v", ".mov", ".webm", ".ogv", ".avi", ".mkv"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".ogg", ".oga", ".m4a", ".flac", ".aac", ".opus"]);
const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown", ".mdx"]);
const CSV_EXTENSIONS = new Set([".csv", ".tsv"]);
const EXCEL_EXTENSIONS = new Set([".xlsx"]);
const ARCHIVE_EXTENSIONS = new Set([".zip"]);

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascript",
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "typescript",
  ".py": "python",
  ".rb": "ruby",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".kt": "kotlin",
  ".scala": "scala",
  ".swift": "swift",
  ".c": "c",
  ".h": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".hpp": "cpp",
  ".cs": "csharp",
  ".php": "php",
  ".sh": "bash",
  ".bash": "bash",
  ".zsh": "bash",
  ".fish": "bash",
  ".ps1": "powershell",
  ".css": "css",
  ".scss": "scss",
  ".sass": "sass",
  ".less": "less",
  ".html": "html",
  ".htm": "html",
  ".xml": "xml",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".toml": "toml",
  ".sql": "sql",
  ".json": "json",
  ".jsonc": "json",
  ".md": "markdown",
  ".markdown": "markdown",
  ".mdx": "markdown",
  ".graphql": "graphql",
  ".gql": "graphql",
  ".proto": "protobuf",
  ".dockerfile": "dockerfile",
  ".lua": "lua",
  ".dart": "dart",
  ".ex": "elixir",
  ".exs": "elixir",
  ".hs": "haskell",
  ".clj": "clojure",
  ".zig": "zig",
};

function extension(path: string): string {
  return extname(path).toLowerCase();
}

async function readHead(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function xmlAttribute(attrs: string, name: string): string {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
  return match ? decodeXmlText(match[1]) : "";
}

function columnIndex(reference: string): number {
  const letters = /^([A-Z]+)/i.exec(reference)?.[1]?.toUpperCase() ?? "";
  let index = 0;
  for (const char of letters) index = index * 26 + (char.charCodeAt(0) - 64);
  return Math.max(0, index - 1);
}

function parseSharedStrings(buffer: Buffer, entries: Map<string, ReturnType<typeof parseZipEntries>[number]>): string[] {
  const xml = readZipText(buffer, entries, "xl/sharedStrings.xml");
  if (!xml) return [];
  const strings: string[] = [];
  const pattern = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml))) strings.push(xmlTextNodes(match[1]).join(""));
  return strings;
}

function parseWorksheet(xml: string, shared: string[]): string[][] {
  const rows: string[][] = [];
  const rowPattern = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowPattern.exec(xml)) && rows.length < 200) {
    const cells: string[] = [];
    const cellPattern = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellPattern.exec(rowMatch[1])) && cells.length < 50) {
      const attrs = cellMatch[1];
      const body = cellMatch[2];
      const type = xmlAttribute(attrs, "t");
      const reference = xmlAttribute(attrs, "r");
      const index = reference ? columnIndex(reference) : cells.length;
      let value = "";
      if (type === "s") {
        const sharedIndex = Number(/<v[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "");
        value = shared[sharedIndex] ?? "";
      } else if (type === "inlineStr") {
        value = xmlTextNodes(body).join("");
      } else if (type === "b") {
        value = /<v[^>]*>1<\/v>/.test(body) ? "TRUE" : "FALSE";
      } else {
        value = decodeXmlText(/<v[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "");
      }
      while (cells.length < index) cells.push("");
      cells[index] = value;
    }
    rows.push(cells);
  }
  return rows;
}

function parseXlsx(buffer: Buffer): AttachedSheet[] {
  const entries = zipEntryMap(buffer);
  const workbook = readZipText(buffer, entries, "xl/workbook.xml");
  if (!workbook) throw new Error("Workbook metadata is missing.");
  const relsXml = readZipText(buffer, entries, "xl/_rels/workbook.xml.rels") ?? "";
  const rels = new Map<string, string>();
  for (const match of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = xmlAttribute(match[1], "Id");
    const target = xmlAttribute(match[1], "Target");
    if (id && target) rels.set(id, target.replace(/^\/+/, ""));
  }

  const shared = parseSharedStrings(buffer, entries);
  const sheets: AttachedSheet[] = [];
  const sheetPattern = /<sheet\b([^>]*)\/?>/g;
  let index = 0;
  for (const match of workbook.matchAll(sheetPattern)) {
    if (sheets.length >= 40) break;
    index += 1;
    const name = xmlAttribute(match[1], "name") || `Sheet ${index}`;
    const relId = xmlAttribute(match[1], "r:id");
    const target = rels.get(relId) || `worksheets/sheet${index}.xml`;
    const path = target.startsWith("xl/") ? target : `xl/${target}`;
    const xml = readZipText(buffer, entries, path);
    if (!xml) continue;
    sheets.push({ name, rows: parseWorksheet(xml, shared) });
  }
  if (!sheets.length) throw new Error("No worksheets found.");
  return sheets;
}

function parsePptx(buffer: Buffer): AttachedSlide[] {
  const entries = parseZipEntries(buffer)
    .filter((entry) => /^ppt\/slides\/slide\d+\.xml$/.test(entry.name))
    .sort((a, b) => {
      const an = Number(/slide(\d+)\.xml$/.exec(a.name)?.[1] ?? 0);
      const bn = Number(/slide(\d+)\.xml$/.exec(b.name)?.[1] ?? 0);
      return an - bn;
    })
    .slice(0, 200);
  return entries.map((entry) => ({
    number: Number(/slide(\d+)\.xml$/.exec(entry.name)?.[1] ?? 0),
    texts: xmlTextNodes(readZipEntry(buffer, entry).toString("utf8"), "a:t").filter(Boolean),
  }));
}

function classify(path: string): AttachedPreviewKind {
  const ext = extension(path);
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  if (ext === ".pdf") return "pdf";
  if (ext === ".html" || ext === ".htm") return "html";
  if (MARKDOWN_EXTENSIONS.has(ext)) return "markdown";
  if (CSV_EXTENSIONS.has(ext)) return "csv";
  if (EXCEL_EXTENSIONS.has(ext)) return "excel";
  if (ext === ".pptx") return "pptx";
  if (ARCHIVE_EXTENSIONS.has(ext)) return "zip";
  if (isAttachedText(path)) {
    if (ext === ".json" || ext === ".jsonc" || LANGUAGE_BY_EXTENSION[ext]) return "code";
    return "text";
  }
  return "unsupported";
}

export async function buildAttachedPreview(file: AttachedFileRecord): Promise<AttachedPreview> {
  const kind = classify(file.path);
  const mime = attachmentMime(file.path);
  const base: AttachedPreview = { file, kind, mime, raw: false };

  if (kind === "image" || kind === "video" || kind === "audio" || kind === "pdf") return base;

  if (kind === "unsupported") {
    return {
      ...base,
      note: "This file type cannot be previewed in the browser. Download it to open it locally.",
    };
  }

  if (kind === "html" || kind === "markdown" || kind === "csv" || kind === "text" || kind === "code") {
    const head = await readHead(file.path, MAX_TEXT_BYTES);
    return {
      ...base,
      raw: true,
      language: LANGUAGE_BY_EXTENSION[extension(file.path)] ?? "",
      content: head.toString("utf8"),
      ...(file.size > MAX_TEXT_BYTES ? { note: "Preview truncated to the first 2 MB." } : {}),
    };
  }

  if (file.size > MAX_ARCHIVE_BYTES) {
    return { ...base, kind: "unsupported", note: "This archive is too large to preview. Download it to open it locally." };
  }
  const buffer = await readFile(file.path);
  if (kind === "excel") {
    try {
      return { ...base, sheets: parseXlsx(buffer) };
    } catch (err) {
      return { ...base, kind: "unsupported", note: `Could not read the spreadsheet: ${(err as Error).message}` };
    }
  }
  if (kind === "pptx") {
    try {
      return { ...base, slides: parsePptx(buffer) };
    } catch (err) {
      return { ...base, kind: "unsupported", note: `Could not read the presentation: ${(err as Error).message}` };
    }
  }
  if (kind === "zip") {
    try {
      const entries = parseZipEntries(buffer)
        .slice(0, 1000)
        .map((entry) => ({ name: entry.name, size: entry.size, directory: entry.directory }));
      return { ...base, entries };
    } catch (err) {
      return { ...base, kind: "unsupported", note: `Could not read the archive: ${(err as Error).message}` };
    }
  }

  return base;
}
