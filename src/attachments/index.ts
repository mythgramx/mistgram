import { mkdir, rm, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import { datadir } from "../datadir/index.ts";
import { Mutex } from "../util/async.ts";
import { createLogger } from "../util/logger.ts";
import { isFile, newStoreId, readJson, STORE_ID_PATTERN, writeJson } from "../util/store.ts";

const log = createLogger("attachments");
const REGISTRY_VERSION = 1;
const SESSION_PATTERN = /^[a-z0-9]{8,64}$/;

export interface AttachedFileRecord {
  id: string;
  sessionId: string;
  /** Absolute path of the attached file. The file is never copied. */
  path: string;
  name: string;
  size: number;
  mime: string;
  createdAt: number;
}

interface AttachedFileRegistry {
  version: number;
  updatedAt: number;
  files: AttachedFileRecord[];
}

const lock = new Mutex();

const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  ".avi": "video/x-msvideo",
  ".mkv": "video/x-matroska",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
  ".opus": "audio/opus",
  ".pdf": "application/pdf",
  ".html": "text/html",
  ".htm": "text/html",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".mdx": "text/markdown",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".json": "application/json",
  ".jsonc": "application/json",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".toml": "application/toml",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xls": "application/vnd.ms-excel",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".ppt": "application/vnd.ms-powerpoint",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".doc": "application/msword",
  ".zip": "application/zip",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
  ".tgz": "application/gzip",
  ".7z": "application/x-7z-compressed",
  ".rar": "application/vnd.rar",
  ".wasm": "application/wasm",
};

const TEXT_EXTENSIONS = new Set([
  ".txt", ".log", ".md", ".markdown", ".mdx", ".csv", ".tsv", ".json", ".jsonc", ".xml", ".yaml", ".yml",
  ".toml", ".ini", ".cfg", ".conf", ".env", ".html", ".htm", ".css", ".scss", ".sass", ".less", ".js", ".mjs",
  ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".vue", ".svelte", ".py", ".pyi", ".rb", ".php", ".go", ".rs",
  ".java", ".kt", ".kts", ".scala", ".swift", ".m", ".mm", ".c", ".h", ".cc", ".cpp", ".hpp", ".cs", ".fs",
  ".fsx", ".vb", ".lua", ".pl", ".pm", ".r", ".jl", ".dart", ".ex", ".exs", ".erl", ".hrl", ".clj", ".cljs",
  ".hs", ".elm", ".sol", ".zig", ".nim", ".sh", ".bash", ".zsh", ".fish", ".ps1", ".bat", ".cmd", ".sql",
  ".graphql", ".gql", ".proto", ".tf", ".tfvars", ".hcl", ".dockerfile", ".make", ".mk", ".gradle", ".properties",
  ".lock", ".gitignore", ".dockerignore", ".editorconfig", ".prettierrc", ".eslintrc", ".babelrc", ".patch",
  ".diff", ".tex", ".bib", ".org", ".adoc", ".asciidoc", ".ipynb", ".srt", ".vtt", ".svg",
]);

export function attachmentMime(path: string): string {
  return MIME_BY_EXTENSION[extname(path).toLowerCase()] ?? "application/octet-stream";
}

export function isAttachedText(path: string): boolean {
  return TEXT_EXTENSIONS.has(extname(path).toLowerCase());
}

export function attachedFilesDir(): string {
  return datadir.attachedFiles;
}

function sessionDir(sessionId: string): string {
  if (!SESSION_PATTERN.test(sessionId)) throw new Error("Invalid session id.");
  return join(attachedFilesDir(), sessionId);
}

function registryFile(sessionId: string): string {
  return join(sessionDir(sessionId), "attachments.json");
}

function normalizeRecord(entry: unknown): AttachedFileRecord | null {
  if (!entry || typeof entry !== "object") return null;
  const value = entry as Record<string, unknown>;
  const id = String(value.id ?? "").trim();
  const sessionId = String(value.sessionId ?? "").trim();
  const path = String(value.path ?? "").trim();
  if (!STORE_ID_PATTERN.test(id) || !SESSION_PATTERN.test(sessionId) || !isAbsolute(path)) return null;
  const size = Number(value.size ?? 0);
  const createdAt = Number(value.createdAt ?? Date.now());
  return {
    id,
    sessionId,
    path,
    name: String(value.name ?? basename(path)),
    size: Number.isFinite(size) ? size : 0,
    mime: String(value.mime ?? attachmentMime(path)),
    createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
  };
}

async function writeRegistryUnlocked(sessionId: string, files: AttachedFileRecord[]): Promise<void> {
  await mkdir(sessionDir(sessionId), { recursive: true });
  const registry: AttachedFileRegistry = {
    version: REGISTRY_VERSION,
    updatedAt: Date.now(),
    files: [...files].toSorted((a, b) => a.createdAt - b.createdAt),
  };
  await writeJson(registryFile(sessionId), registry);
}

async function readRegistryUnlocked(sessionId: string): Promise<AttachedFileRecord[]> {
  const parsed = await readJson<AttachedFileRegistry | AttachedFileRecord[]>(registryFile(sessionId));
  const list = Array.isArray(parsed) ? parsed : parsed?.files ?? [];
  const records = new Map<string, AttachedFileRecord>();
  for (const entry of list) {
    const record = normalizeRecord(entry);
    if (record && record.sessionId === sessionId) records.set(record.id, record);
  }
  return [...records.values()];
}

/** Validate a path and attach it to the session. Existing paths are reused, never duplicated. */
export async function attachFilesToSession(sessionId: string, paths: string[]): Promise<AttachedFileRecord[]> {
  return lock.run(async () => {
    const directory = sessionDir(sessionId);
    await mkdir(directory, { recursive: true });
    const records = await readRegistryUnlocked(sessionId);
    const byPath = new Map(records.map((record) => [resolve(record.path), record]));
    const next = [...records];
    let dirty = false;

    for (const raw of paths) {
      if (!isAbsolute(raw)) throw new Error(`Path must be absolute: ${raw}`);
      const path = resolve(raw);
      if (!(await isFile(path))) throw new Error(`Not a file: ${path}`);
      const info = await stat(path);
      const existing = byPath.get(path);
      if (existing) {
        const name = basename(path);
        const mime = attachmentMime(path);
        if (existing.size !== info.size || existing.name !== name || existing.mime !== mime) {
          existing.size = info.size;
          existing.name = name;
          existing.mime = mime;
          dirty = true;
        }
        continue;
      }
      const record: AttachedFileRecord = {
        id: newStoreId(),
        sessionId,
        path,
        name: basename(path),
        size: info.size,
        mime: attachmentMime(path),
        createdAt: Date.now(),
      };
      byPath.set(path, record);
      next.push(record);
      dirty = true;
    }

    if (dirty) await writeRegistryUnlocked(sessionId, next);
    const requested = [...new Set(paths.map((path) => resolve(path)))];
    return requested
      .map((path) => byPath.get(path))
      .filter((record): record is AttachedFileRecord => Boolean(record));
  });
}

export interface AttachedFileSeed {
  id: string;
  path: string;
  createdAt?: number;
}

/** Copy attachment records into another session, keeping their ids so replayed events still resolve. */
export async function copyAttachedFiles(sessionId: string, seeds: AttachedFileSeed[]): Promise<void> {
  await lock.run(async () => {
    const records = await readRegistryUnlocked(sessionId);
    const byId = new Map(records.map((record) => [record.id, record]));
    let dirty = false;
    for (const seed of seeds) {
      if (!STORE_ID_PATTERN.test(seed.id) || !isAbsolute(seed.path)) continue;
      const path = resolve(seed.path);
      const info = await stat(path).catch(() => null);
      if (!info?.isFile()) continue;
      byId.set(seed.id, {
        id: seed.id,
        sessionId,
        path,
        name: basename(path),
        size: info.size,
        mime: attachmentMime(path),
        createdAt: seed.createdAt ?? Date.now(),
      });
      dirty = true;
    }
    if (dirty) await writeRegistryUnlocked(sessionId, [...byId.values()]);
  });
}

export async function listAttachedFiles(sessionId: string): Promise<AttachedFileRecord[]> {
  if (!SESSION_PATTERN.test(sessionId)) return [];
  return lock.run(async () => readRegistryUnlocked(sessionId));
}

export async function getAttachedFile(sessionId: string, id: string): Promise<AttachedFileRecord> {
  return lock.run(async () => {
    const records = await readRegistryUnlocked(sessionId);
    const record = records.find((value) => value.id === id);
    if (!record) throw new Error(`Attached file “${id}” was not found.`);
    if (!(await isFile(record.path))) throw new Error(`Attached file is missing: ${record.path}`);
    return record;
  });
}

export async function deleteSessionAttachedFiles(sessionId: string): Promise<void> {
  if (!SESSION_PATTERN.test(sessionId)) return;
  await lock.run(async () => {
    const directory = sessionDir(sessionId);
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  });
  log.debug(`removed attached files for ${sessionId}`);
}

export async function ensureAttachedFilesStore(): Promise<void> {
  await mkdir(attachedFilesDir(), { recursive: true });
}
