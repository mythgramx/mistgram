import { readdir, readFile, stat } from "node:fs/promises";
import { join, extname, basename } from "node:path";
import { looksBinary, isIgnoredDir } from "../util/fs.ts";

export const TEXT_EXTENSIONS = new Set([
  ".txt", ".md", ".markdown", ".mdx", ".rst", ".log", ".csv", ".tsv", ".json", ".jsonc", ".json5", ".yaml", ".yml",
  ".toml", ".ini", ".cfg", ".conf", ".env", ".xml", ".html", ".htm", ".css", ".scss", ".sass", ".less", ".svg",
  ".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".vue", ".svelte", ".py", ".pyi", ".rb", ".php",
  ".go", ".rs", ".java", ".kt", ".kts", ".scala", ".swift", ".m", ".mm", ".c", ".h", ".cc", ".cpp", ".hpp", ".cs",
  ".fs", ".fsx", ".vb", ".lua", ".pl", ".pm", ".r", ".jl", ".dart", ".ex", ".exs", ".erl", ".hrl", ".clj", ".cljs",
  ".hs", ".elm", ".sol", ".zig", ".nim", ".sh", ".bash", ".zsh", ".fish", ".ps1", ".bat", ".cmd", ".sql", ".graphql",
  ".gql", ".proto", ".tf", ".tfvars", ".hcl", ".dockerfile", ".make", ".mk", ".gradle", ".properties", ".lock",
  ".gitignore", ".dockerignore", ".editorconfig", ".prettierrc", ".eslintrc", ".babelrc", ".patch", ".diff", ".tex",
  ".bib", ".org", ".adoc", ".asciidoc", ".ipynb", ".srt", ".vtt",
]);

const TEXT_FILENAMES = new Set([
  "dockerfile", "makefile", "rakefile", "gemfile", "procfile", "license", "readme", "changelog", "authors",
  ".gitignore", ".dockerignore", ".env", ".npmrc", ".nvmrc", ".editorconfig", "cmakelists.txt",
]);

export function isProbablyText(path: string): boolean {
  const base = basename(path).toLowerCase();
  if (TEXT_FILENAMES.has(base)) return true;
  const ext = extname(base);
  if (!ext) return false;
  return TEXT_EXTENSIONS.has(ext);
}

export interface WalkedFile {
  path: string;
  size: number;
}

/** Walk a directory, skipping VCS/dependency/build folders and binary files. */
export async function walkFiles(root: string, opts: { recursive: boolean; maxFiles?: number } = { recursive: true }): Promise<WalkedFile[]> {
  const out: WalkedFile[] = [];
  const maxFiles = opts.maxFiles ?? 20_000;
  const stack: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }];
  while (stack.length && out.length < maxFiles) {
    const { dir, depth } = stack.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!opts.recursive) continue;
        if (isIgnoredDir(entry.name) || entry.name.startsWith(".git")) continue;
        stack.push({ dir: full, depth: depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      if (!isProbablyText(full)) continue;
      let size = 0;
      try {
        size = (await stat(full)).size;
      } catch {
        continue;
      }
      out.push({ path: full, size });
      if (out.length >= maxFiles) break;
    }
  }
  return out;
}

export async function readTextIfText(path: string): Promise<string | null> {
  try {
    const buf = await readFile(path);
    if (looksBinary(buf)) return null;
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

export const MAX_FILE_READ_LINES = 4000;
export const MAX_LINE_CHARS = 4000;
export const MAX_DIRECTORY_READ_LINES = 50_000;
