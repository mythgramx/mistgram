import { isAbsolute, resolve, normalize } from "node:path";
import { stat } from "node:fs/promises";

/** Every tool in Mistgram requires absolute paths. Rejects relative input early with a clear message. */
export function requireAbsolute(p: string, field = "path"): string {
  if (typeof p !== "string" || p.trim() === "") throw new Error(`${field} is required`);
  if (!isAbsolute(p)) throw new Error(`${field} must be an absolute path (got: ${p})`);
  return normalize(p);
}

export async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

export function displayPath(p: string): string {
  return resolve(p);
}

/** Coarse binary sniffing used by read_directory to skip non-text files. */
export function looksBinary(buf: Uint8Array): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

const IGNORED_DIRS = new Set([
  ".git", ".hg", ".svn", "node_modules", "bower_components", ".venv", "venv", "__pycache__",
  "dist", "build", "out", ".next", ".nuxt", ".cache", "coverage", "target", ".idea", ".vscode",
  ".mistgram", ".mythgram", ".DS_Store", ".terraform", ".gradle", ".mypy_cache", ".pytest_cache", ".ruff_cache",
]);

export function isIgnoredDir(name: string): boolean {
  return IGNORED_DIRS.has(name);
}

export function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}
