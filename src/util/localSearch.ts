import { readFile, stat } from "node:fs/promises";
import { looksBinary } from "./fs.ts";

/** One matching line from a memory or knowledge file. */
export interface LocalSearchHit {
  file: string;
  line: number;
  text: string;
  score: number;
}

export const LOCAL_SEARCH_MAX_RESULTS = 100;

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_LINE_CHARS = 320;

/** Words that carry no signal in a natural-language query. */
const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "what", "when", "where", "which", "how", "why",
  "are", "was", "were", "has", "have", "had", "does", "did", "can", "could", "should", "would", "about",
  "into", "over", "under", "than", "then", "there", "their", "them", "they", "you", "your", "our", "its",
  "use", "using", "used", "tell", "give", "show", "find", "search", "please", "any", "all", "not",
]);

/**
 * Split a natural-language query into searchable terms. A query made only of stopwords keeps its
 * raw words so a search for "how" still matches something.
 */
export function queryTerms(query: string): string[] {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9_.-]+/)
    .filter(Boolean);
  const terms = words.filter((word) => word.length >= 2 && !STOPWORDS.has(word));
  return [...new Set(terms.length ? terms : words)];
}

/**
 * Line-based search across files. Every query term found on a line adds one point; an exact
 * phrase match adds a bonus, so the most relevant lines sort first.
 */
export async function searchFiles(files: string[], query: string, limit = LOCAL_SEARCH_MAX_RESULTS): Promise<LocalSearchHit[]> {
  const terms = queryTerms(query);
  if (!terms.length) return [];
  const phrase = query.trim().toLowerCase();
  const hits: LocalSearchHit[] = [];

  for (const file of files) {
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || info.size === 0 || info.size > MAX_FILE_BYTES) continue;
    const buffer = await readFile(file).catch(() => null);
    if (!buffer || looksBinary(buffer)) continue;

    const lines = buffer.toString("utf8").split("\n");
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      if (!line.trim()) continue;
      const lower = line.toLowerCase();
      let score = 0;
      for (const term of terms) if (lower.includes(term)) score += 1;
      if (!score) continue;
      if (phrase.length > 2 && lower.includes(phrase)) score += terms.length;
      hits.push({
        file,
        line: index + 1,
        text: line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line.trim(),
        score,
      });
    }
  }

  hits.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.line - b.line);
  return hits.slice(0, limit);
}

/** Render hits as `path:line: text` lines the model can read directly. */
export function formatSearchHits(label: string, query: string, hits: LocalSearchHit[], fileCount: number): string {
  if (!hits.length) {
    return `${label} search: no matches for “${query}” across ${fileCount} file${fileCount === 1 ? "" : "s"}.`;
  }
  const matched = new Set(hits.map((hit) => hit.file)).size;
  const lines = hits.map((hit) => `${hit.file}:${hit.line}: ${hit.text}`);
  return [
    `${label} matches for “${query}” (${hits.length} line${hits.length === 1 ? "" : "s"} in ${matched} of ${fileCount} file${fileCount === 1 ? "" : "s"}):`,
    "",
    ...lines,
    "",
    `Read a file with file_read to see the surrounding context.`,
  ].join("\n");
}
