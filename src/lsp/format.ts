import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { LspCallHierarchyItem, LspHover, LspLocation, LspRange, LspSymbol } from "./client.ts";

const MAX_ITEMS = 50;
const MAX_HOVER = 4000;

const SYMBOL_KINDS = [
  "Unknown", "File", "Module", "Namespace", "Package", "Class", "Method", "Property", "Field",
  "Constructor", "Enum", "Interface", "Function", "Variable", "Constant", "String", "Number",
  "Boolean", "Array", "Object", "Key", "Null", "EnumMember", "Struct", "Event", "Operator", "TypeParameter",
];

export function symbolKind(kind: number | undefined): string {
  return SYMBOL_KINDS[kind ?? 0] ?? "Unknown";
}

export function uriToPath(uri: string): string {
  try {
    return fileURLToPath(uri);
  } catch {
    return uri.replace(/^file:\/\//, "");
  }
}

/** Source lines for the locations we print, read once per file. */
export class SourceCache {
  private files = new Map<string, string[] | null>();

  async line(path: string, lineNumber: number): Promise<string> {
    let lines = this.files.get(path);
    if (lines === undefined) {
      try {
        lines = (await readFile(path, "utf8")).split("\n");
      } catch {
        lines = null;
      }
      this.files.set(path, lines);
    }
    const text = lines?.[lineNumber] ?? "";
    const trimmed = text.trim();
    return trimmed.length > 160 ? `${trimmed.slice(0, 157)}…` : trimmed;
  }
}

export function isLocation(value: unknown): value is LspLocation {
  return Boolean(value && typeof value === "object" && typeof (value as LspLocation).uri === "string" && (value as LspLocation).range);
}

/** `definition`/`references`/`implementation` may answer with Location, Location[] or LocationLink[]. */
export function normalizeLocations(result: unknown): LspLocation[] {
  if (!result) return [];
  const items = Array.isArray(result) ? result : [result];
  const out: LspLocation[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const link = item as { targetUri?: string; targetRange?: LspRange; targetSelectionRange?: LspRange };
    if (typeof link.targetUri === "string") {
      out.push({ uri: link.targetUri, range: link.targetSelectionRange ?? link.targetRange ?? { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } });
      continue;
    }
    if (isLocation(item)) out.push(item);
  }
  return out;
}

export async function formatLocations(label: string, locations: LspLocation[], sources: SourceCache): Promise<string> {
  if (!locations.length) return `${label}: no results`;
  const shown = locations.slice(0, MAX_ITEMS);
  const lines: string[] = [`${label}: ${locations.length} result${locations.length === 1 ? "" : "s"}`];
  for (const location of shown) {
    const path = uriToPath(location.uri);
    const line = location.range.start.line;
    const character = location.range.start.character;
    const source = await sources.line(path, line);
    lines.push(`${path}:${line + 1}:${character + 1}${source ? `  ${source}` : ""}`);
  }
  if (locations.length > shown.length) lines.push(`[truncated at ${MAX_ITEMS} results]`);
  return lines.join("\n");
}

function hoverText(contents: unknown): string {
  if (!contents) return "";
  if (typeof contents === "string") return contents;
  if (Array.isArray(contents)) return contents.map(hoverText).filter(Boolean).join("\n\n");
  if (typeof contents === "object") {
    const value = (contents as { value?: unknown }).value;
    if (typeof value === "string") return value;
  }
  return "";
}

export function formatHover(hover: LspHover | null): string {
  const text = hoverText(hover?.contents).trim();
  if (!text) return "hover: no information at this position";
  const clipped = text.length > MAX_HOVER ? `${text.slice(0, MAX_HOVER)}\n[truncated]` : text;
  return `hover:\n${clipped}`;
}

export function formatDocumentSymbols(symbols: LspSymbol[] | null, fallbackUri?: string): string {
  if (!symbols || !symbols.length) return "documentSymbol: no symbols in this file";
  const lines: string[] = [`documentSymbol: ${symbols.length} top-level symbol${symbols.length === 1 ? "" : "s"}`];
  const walk = (items: LspSymbol[], depth: number) => {
    for (const symbol of items) {
      const position = symbol.selectionRange?.start ?? symbol.range?.start;
      const where = position ? `  ${position.line + 1}:${position.character + 1}` : "";
      const container = symbol.containerName ? `  in ${symbol.containerName}` : "";
      const detail = symbol.detail ? `  ${symbol.detail}` : "";
      lines.push(`${"  ".repeat(depth)}${symbol.name}  [${symbolKind(symbol.kind)}]${where}${container}${detail}`);
      if (symbol.children?.length) walk(symbol.children, depth + 1);
    }
  };
  walk(symbols, 0);
  if (!symbols.some((symbol) => symbol.range) && fallbackUri) {
    const path = uriToPath(fallbackUri);
    lines.push(`(symbols reported for ${path})`);
  }
  return lines.join("\n");
}

export function formatWorkspaceSymbols(symbols: LspSymbol[] | null): string {
  if (!symbols || !symbols.length) return "workspaceSymbol: no matching symbols";
  const shown = symbols.slice(0, MAX_ITEMS);
  const lines = [`workspaceSymbol: ${symbols.length} result${symbols.length === 1 ? "" : "s"}`];
  for (const symbol of shown) {
    const location = symbol.location;
    const where = location
      ? `${uriToPath(location.uri)}:${location.range.start.line + 1}:${location.range.start.character + 1}`
      : symbol.range
        ? `${symbol.range.start.line + 1}:${symbol.range.start.character + 1}`
        : "";
    const container = symbol.containerName ? `  in ${symbol.containerName}` : "";
    lines.push(`${symbol.name}  [${symbolKind(symbol.kind)}]  ${where}${container}`);
  }
  if (symbols.length > shown.length) lines.push(`[truncated at ${MAX_ITEMS} results]`);
  return lines.join("\n");
}

export function formatCallHierarchyItems(items: LspCallHierarchyItem[] | null): string {
  if (!items || !items.length) return "prepareCallHierarchy: no symbol at this position";
  const lines = [`prepareCallHierarchy: ${items.length} item${items.length === 1 ? "" : "s"}`];
  for (const item of items) {
    const start = item.selectionRange?.start ?? item.range.start;
    lines.push(`${item.name}  [${symbolKind(item.kind)}]  ${uriToPath(item.uri)}:${start.line + 1}:${start.character + 1}${item.detail ? `  ${item.detail}` : ""}`);
  }
  return lines.join("\n");
}

interface IncomingCall {
  from: LspCallHierarchyItem;
  fromRanges: LspRange[];
}

interface OutgoingCall {
  to: LspCallHierarchyItem;
  fromRanges: LspRange[];
}

export function formatIncomingCalls(entries: { item: LspCallHierarchyItem; calls: IncomingCall[] }[]): string {
  if (!entries.length) return "incomingCalls: no symbol at this position";
  const lines: string[] = [];
  for (const { item, calls } of entries) {
    lines.push(`${item.name}  [${symbolKind(item.kind)}]  incoming calls: ${calls.length}`);
    for (const call of calls.slice(0, MAX_ITEMS)) {
      const start = call.from.selectionRange?.start ?? call.from.range.start;
      const at = call.fromRanges[0]?.start;
      lines.push(`  <- ${call.from.name}  [${symbolKind(call.from.kind)}]  ${uriToPath(call.from.uri)}:${start.line + 1}:${start.character + 1}${at ? `  (call at ${at.line + 1}:${at.character + 1})` : ""}`);
    }
  }
  return lines.join("\n");
}

export function formatOutgoingCalls(entries: { item: LspCallHierarchyItem; calls: OutgoingCall[] }[]): string {
  if (!entries.length) return "outgoingCalls: no symbol at this position";
  const lines: string[] = [];
  for (const { item, calls } of entries) {
    lines.push(`${item.name}  [${symbolKind(item.kind)}]  outgoing calls: ${calls.length}`);
    for (const call of calls.slice(0, MAX_ITEMS)) {
      const start = call.to.selectionRange?.start ?? call.to.range.start;
      const at = call.fromRanges[0]?.start;
      lines.push(`  -> ${call.to.name}  [${symbolKind(call.to.kind)}]  ${uriToPath(call.to.uri)}:${start.line + 1}:${start.character + 1}${at ? `  (call at ${at.line + 1}:${at.character + 1})` : ""}`);
    }
  }
  return lines.join("\n");
}
