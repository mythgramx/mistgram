import { spawn } from "node:child_process";
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { datadir } from "../datadir/index.ts";
import { fetchWebUrls } from "../scrape/index.ts";
import { Mutex } from "../util/async.ts";
import { createLogger } from "../util/logger.ts";
import { searchFiles, type LocalSearchHit } from "../util/localSearch.ts";
import { isInside, newStoreId, readJson, safeFilename, writeJson } from "../util/store.ts";

const log = createLogger("knowledge");
const REGISTRY_VERSION = 1;
const MAX_NAME = 120;
const MAX_USE_WHEN = 500;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const CURL_TIMEOUT_MS = 60_000;
const CURL_MAX_BYTES = 2 * 1024 * 1024;
const GUIDE_FILE = "KNOWLEDGE.md";

export type KnowledgeItemKind = "upload" | "docs" | "curl" | "text";

export interface KnowledgeFileEntry {
  /** Path relative to the knowledge folder, for example `files/notes.md`. */
  name: string;
  /** Absolute path of the stored file. */
  file: string;
  size: number;
  kind: KnowledgeItemKind | "file";
}

export interface KnowledgeRecord {
  id: string;
  /** Display name, unique across the store. */
  name: string;
  /** Folder name inside `.mistgram/knowledge`. */
  slug: string;
  /** Guidance for the agent: when this knowledge applies. */
  useWhen: string;
  /** Absolute path of the knowledge folder. */
  dir: string;
  /** Absolute path of the folder holding the files. */
  filesDir: string;
  files: KnowledgeFileEntry[];
  createdAt: number;
  updatedAt: number;
}

interface KnowledgeRegistry {
  version: number;
  updatedAt: number;
  knowledge: KnowledgeRecord[];
}

export type KnowledgeItem =
  | { kind: "upload"; path: string }
  | { kind: "docs"; url: string }
  | { kind: "curl"; command: string }
  | { kind: "text"; name?: string; content: string };

export interface KnowledgeStoreView {
  knowledge: KnowledgeRecord[];
  dir: string;
  registryFile: string;
  count: number;
}

const lock = new Mutex();

function storeDir(): string {
  return datadir.knowledge;
}

function registryFile(): string {
  return datadir.knowledgeFile;
}

function knowledgeDir(slug: string): string {
  return join(storeDir(), slug);
}

function filesDirFor(dir: string): string {
  return join(dir, "files");
}

function slugify(raw: string): string {
  const slug = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug || `knowledge-${Date.now().toString(36)}`;
}

function validateName(raw: unknown): string {
  const name = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!name) throw new Error("Knowledge name is required.");
  if (name.length > MAX_NAME) throw new Error(`Knowledge name must be ${MAX_NAME} characters or fewer.`);
  return name;
}

function validateUseWhen(raw: unknown): string {
  const value = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!value) throw new Error("“Use when” is required: describe when this knowledge applies.");
  if (value.length > MAX_USE_WHEN) throw new Error(`“Use when” must be ${MAX_USE_WHEN} characters or fewer.`);
  return value;
}

async function exists(path: string): Promise<boolean> {
  return Boolean(await stat(path).catch(() => null));
}

async function isDirectory(path: string): Promise<boolean> {
  const info = await stat(path).catch(() => null);
  return info?.isDirectory() ?? false;
}

/** A free path inside a directory, keeping the original extension. */
async function uniquePath(dir: string, filename: string): Promise<string> {
  const safe = safeFilename(filename) || "file";
  const ext = extname(safe);
  const base = ext ? safe.slice(0, safe.length - ext.length) : safe;
  let candidate = safe;
  let counter = 2;
  while (await exists(join(dir, candidate))) candidate = `${base}-${counter++}${ext}`;
  return join(dir, candidate);
}

async function copyTree(source: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  const entries = await readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) {
      await copyTree(from, to);
      continue;
    }
    if (entry.isFile()) await copyFile(from, to);
  }
}

/** All regular files inside a knowledge folder, with sizes and relative names. */
async function listFiles(dir: string): Promise<{ name: string; file: string; size: number }[]> {
  const out: { name: string; file: string; size: number }[] = [];
  const stack: string[] = [dir];
  while (stack.length && out.length < 2000) {
    const current = stack.pop()!;
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const info = await stat(full).catch(() => null);
      if (!info) continue;
      out.push({ name: full.slice(dir.length + 1).split("\\").join("/"), file: full, size: info.size });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function frontmatterValue(content: string, key: string): string | null {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content.replace(/^\uFEFF/, ""))?.[1];
  if (!block) return null;
  const match = new RegExp(`^${key}\\s*:\\s*(.+)$`, "m").exec(block);
  if (!match) return null;
  const raw = match[1].trim();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "string") return parsed;
  } catch {
    // Not JSON-quoted: strip surrounding quotes manually.
  }
  return raw.replace(/^["']|["']$/g, "");
}

function guideContent(record: Pick<KnowledgeRecord, "name" | "useWhen" | "files">): string {
  const files = record.files.length
    ? record.files.map((file) => `- \`${file.name}\` (${file.size} bytes)`).join("\n")
    : "- (no files yet)";
  return `---
name: ${JSON.stringify(record.name)}
use_when: ${JSON.stringify(record.useWhen)}
---

# ${record.name}

${record.useWhen}

## Files

${files}

Read a file with \`file_read\` using its absolute path under \`files/\`.
`;
}

async function writeGuide(record: KnowledgeRecord): Promise<void> {
  await writeFile(join(record.dir, GUIDE_FILE), guideContent(record), "utf8");
}

function normalizeRecord(entry: unknown): KnowledgeRecord | null {
  if (!entry || typeof entry !== "object") return null;
  const value = entry as KnowledgeRecord;
  const name = String(value.name ?? "").trim();
  const slug = String(value.slug ?? "").trim();
  const dir = String(value.dir ?? "").trim();
  if (!name || !slug || !dir) return null;
  return {
    id: String(value.id ?? "").trim() || newStoreId(),
    name,
    slug,
    useWhen: String(value.useWhen ?? "").slice(0, MAX_USE_WHEN),
    dir,
    filesDir: String(value.filesDir ?? filesDirFor(dir)),
    files: Array.isArray(value.files)
      ? value.files
          .filter((file) => file && typeof file === "object" && typeof file.file === "string")
          .map((file) => ({
            name: String(file.name ?? basename(file.file)),
            file: file.file,
            size: Number(file.size) || 0,
            kind: (file.kind as KnowledgeFileEntry["kind"]) ?? "file",
          }))
      : [],
    createdAt: Number(value.createdAt) || Date.now(),
    updatedAt: Number(value.updatedAt) || Date.now(),
  };
}

async function readRegistry(): Promise<KnowledgeRegistry> {
  const parsed = await readJson<KnowledgeRegistry>(registryFile());
  if (!parsed || !Array.isArray(parsed.knowledge)) {
    return { version: REGISTRY_VERSION, updatedAt: Date.now(), knowledge: [] };
  }
  return {
    version: REGISTRY_VERSION,
    updatedAt: Number(parsed.updatedAt) || 0,
    knowledge: parsed.knowledge.map(normalizeRecord).filter((record): record is KnowledgeRecord => Boolean(record)),
  };
}

async function writeRegistry(records: KnowledgeRecord[]): Promise<void> {
  await mkdir(storeDir(), { recursive: true });
  const registry: KnowledgeRegistry = {
    version: REGISTRY_VERSION,
    updatedAt: Date.now(),
    knowledge: [...records].sort((a, b) => a.name.localeCompare(b.name)),
  };
  await writeJson(registryFile(), registry);
}

/** Refresh the file list, preserving the kind recorded for a file that is still present. */
async function refreshFiles(record: KnowledgeRecord): Promise<KnowledgeRecord> {
  const previous = new Map(record.files.map((file) => [file.file, file.kind]));
  const files = await listFiles(record.filesDir);
  return {
    ...record,
    filesDir: filesDirFor(record.dir),
    files: files.map((file) => ({
      ...file,
      kind: previous.get(file.file) ?? "file",
    })),
  };
}

/**
 * Reconcile the registry with the directory: drop entries whose folder vanished, refresh file
 * lists, and adopt folders the agent created without registering them.
 */
async function reconcileUnlocked(): Promise<KnowledgeRecord[]> {
  await mkdir(storeDir(), { recursive: true });
  const registry = await readRegistry();
  const bySlug = new Map<string, KnowledgeRecord>();
  const now = Date.now();

  for (const record of registry.knowledge) {
    if (!(await isDirectory(record.dir))) continue;
    bySlug.set(record.slug.toLowerCase(), await refreshFiles(record));
  }

  const entries = await readdir(storeDir(), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const slug = entry.name;
    if (bySlug.has(slug.toLowerCase())) continue;
    const dir = knowledgeDir(slug);
    const filesDir = filesDirFor(dir);
    if (!(await isDirectory(filesDir))) continue;
    const guide = await readFile(join(dir, GUIDE_FILE), "utf8").catch(() => "");
    const name = frontmatterValue(guide, "name") ?? slug;
    const useWhen =
      frontmatterValue(guide, "use_when") ??
      guide
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line && !line.startsWith("#") && !line.startsWith("---") && !line.includes(":")) ??
      "Adopted from disk.";
    bySlug.set(slug.toLowerCase(), {
      id: newStoreId(),
      name: name.slice(0, MAX_NAME),
      slug,
      useWhen: useWhen.slice(0, MAX_USE_WHEN),
      dir,
      filesDir,
      files: [],
      createdAt: now,
      updatedAt: now,
    });
    const adopted = bySlug.get(slug.toLowerCase())!;
    bySlug.set(slug.toLowerCase(), await refreshFiles(adopted));
    if (!guide) await writeGuide(adopted);
  }

  const next = [...bySlug.values()];
  if (JSON.stringify(registry.knowledge) !== JSON.stringify(next)) await writeRegistry(next);
  return next;
}

/** Create the knowledge directory and registry. */
export async function ensureKnowledgeStore(): Promise<KnowledgeRecord[]> {
  return lock.run(async () => reconcileUnlocked());
}

export async function listKnowledge(): Promise<KnowledgeRecord[]> {
  return lock.run(async () => reconcileUnlocked());
}

export async function getKnowledgeStoreView(): Promise<KnowledgeStoreView> {
  const knowledge = await listKnowledge();
  return { knowledge, dir: storeDir(), registryFile: registryFile(), count: knowledge.length };
}

export async function getKnowledge(id: string): Promise<KnowledgeRecord> {
  const records = await listKnowledge();
  const record = records.find((entry) => entry.id === id);
  if (!record) throw new Error(`Knowledge “${id}” was not found.`);
  return record;
}

/** Read one stored file, limited to the knowledge folder. */
export async function readKnowledgeFile(id: string, file: string): Promise<{ knowledge: KnowledgeRecord; file: string; content: string }> {
  const record = await getKnowledge(id);
  const target = record.files.find((entry) => entry.file === file);
  if (!target || !isInside(record.filesDir, target.file)) {
    throw new Error("That file is not part of this knowledge entry.");
  }
  const info = await stat(target.file).catch(() => null);
  if (!info?.isFile()) throw new Error(`File not found: ${target.file}`);
  if (info.size > MAX_FILE_BYTES) throw new Error("This file is too large to preview as text.");
  return { knowledge: record, file: target.file, content: await readFile(target.file, "utf8") };
}

/** Run a curl command the user entered and return its stdout. */
function runCurl(command: string): Promise<string> {
  const trimmed = command.trim();
  if (!/^curl(\s|$)/i.test(trimmed)) throw new Error('The command must start with "curl".');
  return new Promise<string>((resolve, reject) => {
    const isWin = process.platform === "win32";
    const shell = isWin ? (process.env.ComSpec ?? "cmd.exe") : (process.env.SHELL ?? "/bin/sh");
    const args = isWin ? ["/d", "/s", "/c", trimmed] : ["-lc", trimmed];
    const child = spawn(shell, args, {
      cwd: datadir.knowledge,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let size = 0;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`curl timed out after ${Math.round(CURL_TIMEOUT_MS / 1000)} seconds.`));
    }, CURL_TIMEOUT_MS);
    timer.unref?.();

    child.stdout?.on("data", (chunk: Buffer) => {
      if (size >= CURL_MAX_BYTES) return;
      const text = chunk.toString("utf8");
      stdout += text.slice(0, CURL_MAX_BYTES - size);
      size += chunk.length;
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(-4000);
    });
    child.on("error", (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Could not run curl: ${err.message}`));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0 && !stdout.trim()) {
        reject(new Error(`curl exited with code ${code}${stderr.trim() ? `: ${stderr.trim().slice(0, 500)}` : ""}`));
        return;
      }
      resolve(stdout);
    });
  });
}

async function addDocsFile(record: KnowledgeRecord, url: string): Promise<void> {
  const trimmed = url.trim();
  if (!trimmed) throw new Error("A page URL is required.");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("The page URL must be a valid http:// or https:// URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("The page URL must use http:// or https://.");
  }
  // The user asked for the built-in scraper here, regardless of the configured scrape provider.
  const result = await fetchWebUrls({
    url: parsed.toString(),
    format: "markdown",
    crawl: false,
    provider: "builtin",
  });
  const page = result.pages[0];
  if (!page) {
    const reason = result.failures.map((failure) => `${failure.url}: ${failure.error}`).join("; ");
    throw new Error(`Could not fetch ${parsed.toString()}${reason ? `: ${reason}` : "."}`);
  }
  const body = [
    `# ${page.title || page.url}`,
    "",
    `Source: ${page.url}`,
    page.description ? `Description: ${page.description}` : "",
    page.siteName ? `Site: ${page.siteName}` : "",
    "",
    "---",
    "",
    page.markdown || page.text || "(no readable content)",
  ]
    .filter((line) => line !== "")
    .join("\n");
  const target = await uniquePath(record.filesDir, `${parsed.hostname}-${record.slug}.md`);
  await writeFile(target, body, "utf8");
  record.files.push({ name: `files/${basename(target)}`, file: target, size: Buffer.byteLength(body), kind: "docs" });
}

async function addCurlFile(record: KnowledgeRecord, command: string): Promise<void> {
  const output = await runCurl(command);
  const body = [`# curl output`, "", `Command: ${command.trim()}`, "", "```", output.trim(), "```", ""].join("\n");
  const target = await uniquePath(record.filesDir, `curl-${record.slug}.txt`);
  await writeFile(target, body, "utf8");
  record.files.push({ name: `files/${basename(target)}`, file: target, size: Buffer.byteLength(body), kind: "curl" });
}

async function addTextFile(record: KnowledgeRecord, name: string | undefined, content: string): Promise<void> {
  const text = String(content ?? "");
  if (!text.trim()) throw new Error("Text content is required.");
  if (Buffer.byteLength(text, "utf8") > MAX_FILE_BYTES) throw new Error("Text content is too large (maximum 2 MB).");
  const raw = String(name ?? "").trim() || `${record.slug}-note.md`;
  const filename = extname(raw) ? raw : `${raw}.md`;
  const target = await uniquePath(record.filesDir, filename);
  await writeFile(target, text, "utf8");
  record.files.push({ name: `files/${basename(target)}`, file: target, size: Buffer.byteLength(text), kind: "text" });
}

async function addUploadFile(record: KnowledgeRecord, sourcePath: string): Promise<void> {
  const source = String(sourcePath ?? "").trim();
  if (!source) throw new Error("An absolute file or folder path is required.");
  const info = await stat(source).catch(() => null);
  if (!info) throw new Error(`Path not found: ${source}`);

  if (info.isDirectory()) {
    const target = await uniquePath(record.filesDir, basename(source) || "folder");
    await copyTree(source, target);
    const copied = await listFiles(target);
    for (const file of copied) {
      const relative = `files/${basename(target)}/${file.name}`;
      record.files.push({ name: relative, file: file.file, size: file.size, kind: "upload" });
    }
  } else if (info.isFile()) {
    const target = await uniquePath(record.filesDir, basename(source));
    await copyFile(source, target);
    record.files.push({ name: `files/${basename(target)}`, file: target, size: info.size, kind: "upload" });
  } else {
    throw new Error(`Not a regular file or folder: ${source}`);
  }

  // Uploads staged by the app are temporary copies; remove them once they are in the store.
  if (isInside(datadir.uploads, source)) {
    await rm(source, { recursive: true, force: true }).catch(() => {});
  }
}

async function applyItems(record: KnowledgeRecord, items: KnowledgeItem[]): Promise<void> {
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    switch (item.kind) {
      case "upload":
        await addUploadFile(record, item.path);
        break;
      case "docs":
        await addDocsFile(record, item.url);
        break;
      case "curl":
        await addCurlFile(record, item.command);
        break;
      case "text":
        await addTextFile(record, item.name, item.content);
        break;
      default:
        throw new Error(`Unknown knowledge source: ${String((item as { kind?: unknown }).kind)}`);
    }
  }
}

function assertUnique(records: KnowledgeRecord[], name: string, slug: string, ignoreId?: string): void {
  for (const record of records) {
    if (record.id === ignoreId) continue;
    if (record.name.toLowerCase() === name.toLowerCase()) {
      throw new Error(`A knowledge entry named “${record.name}” already exists. Choose another name.`);
    }
    if (record.slug.toLowerCase() === slug.toLowerCase()) {
      throw new Error(`The folder “${record.slug}” is already used by “${record.name}”. Choose another name.`);
    }
  }
}

export async function createKnowledge(input: {
  name: string;
  useWhen: string;
  items?: KnowledgeItem[];
}): Promise<KnowledgeRecord> {
  return lock.run(async () => {
    const name = validateName(input.name);
    const useWhen = validateUseWhen(input.useWhen);
    const records = await reconcileUnlocked();
    const slug = slugify(name);
    assertUnique(records, name, slug);

    const dir = knowledgeDir(slug);
    const filesDir = filesDirFor(dir);
    await mkdir(filesDir, { recursive: true });
    const now = Date.now();
    const record: KnowledgeRecord = {
      id: newStoreId(),
      name,
      slug,
      useWhen,
      dir,
      filesDir,
      files: [],
      createdAt: now,
      updatedAt: now,
    };

    try {
      await applyItems(record, input.items ?? []);
      if (!record.files.length) {
        throw new Error("Add at least one file, page, curl output or text note before saving.");
      }
      record.updatedAt = Date.now();
      await writeGuide(record);
    } catch (err) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }

    await writeRegistry([...records, record]);
    log.info(`created knowledge ${name} (${record.files.length} files)`);
    return record;
  });
}

export async function updateKnowledge(
  id: string,
  patch: { name?: string; useWhen?: string; items?: KnowledgeItem[] },
): Promise<KnowledgeRecord> {
  return lock.run(async () => {
    const records = await reconcileUnlocked();
    const index = records.findIndex((entry) => entry.id === id);
    if (index === -1) throw new Error(`Knowledge “${id}” was not found.`);
    const existing = records[index];

    const name = patch.name === undefined ? existing.name : validateName(patch.name);
    const useWhen = patch.useWhen === undefined ? existing.useWhen : validateUseWhen(patch.useWhen);
    const slug = slugify(name);
    assertUnique(records, name, slug, id);

    let dir = existing.dir;
    if (slug.toLowerCase() !== existing.slug.toLowerCase()) {
      const target = knowledgeDir(slug);
      if (await exists(target)) throw new Error(`The folder “${slug}” already exists.`);
      await rename(existing.dir, target);
      dir = target;
    }

    const record: KnowledgeRecord = {
      ...existing,
      name,
      slug,
      useWhen,
      dir,
      filesDir: filesDirFor(dir),
      updatedAt: Date.now(),
    };
    if (patch.items?.length) await applyItems(record, patch.items);
    record.updatedAt = Date.now();
    await writeGuide(record);
    records[index] = record;
    await writeRegistry(records);
    return record;
  });
}

export async function deleteKnowledge(id: string): Promise<{ deleted: boolean; knowledge: KnowledgeRecord[] }> {
  return lock.run(async () => {
    const records = await reconcileUnlocked();
    const record = records.find((entry) => entry.id === id);
    if (!record) throw new Error(`Knowledge “${id}” was not found.`);
    if (isInside(storeDir(), record.dir)) await rm(record.dir, { recursive: true, force: true });
    const next = records.filter((entry) => entry.id !== id);
    await writeRegistry(next);
    return { deleted: true, knowledge: next };
  });
}

/** Search the guide file and every stored file of every knowledge entry. */
export async function searchKnowledge(query: string): Promise<{ hits: LocalSearchHit[]; files: number }> {
  const records = await listKnowledge();
  const files: string[] = [];
  for (const record of records) {
    const guide = join(record.dir, GUIDE_FILE);
    if (await exists(guide)) files.push(guide);
    for (const file of record.files) files.push(file.file);
  }
  const hits = await searchFiles(files, query);
  return { hits, files: files.length };
}
