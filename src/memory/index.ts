import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { datadir } from "../datadir/index.ts";
import { repo } from "../db/repo.ts";
import { Mutex } from "../util/async.ts";
import { createLogger } from "../util/logger.ts";
import { searchFiles, type LocalSearchHit } from "../util/localSearch.ts";
import { isInside, newStoreId, readJson, safeFilename, writeJson } from "../util/store.ts";

const log = createLogger("memory");
const REGISTRY_VERSION = 1;
const MAX_DESCRIPTION = 300;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_INJECTION_CHARS = 60_000;
const MAX_INJECTION_FILE_CHARS = 20_000;

export interface MemoryRecord {
  id: string;
  /** Display name, derived from the file name without its extension. */
  name: string;
  /** File name inside `.mistgram/memory`, for example `MEMORY.md`. */
  filename: string;
  description: string;
  /** Absolute path of the memory file. */
  file: string;
  /** Append this file to the first user message of a session. */
  sendWithFirstRequest: boolean;
  builtin: boolean;
  createdAt: number;
  updatedAt: number;
}

interface MemoryRegistry {
  version: number;
  updatedAt: number;
  files: MemoryRecord[];
}

export interface MemorySettings {
  /** Master switch. When off, nothing is injected and memory_search refuses to run. */
  enabled: boolean;
  /** Append memory to every sub-agent run as well. */
  subagents: boolean;
}

export interface MemoryStoreView {
  files: MemoryRecord[];
  settings: MemorySettings;
  dir: string;
  registryFile: string;
  count: number;
}

interface BuiltinFile {
  filename: string;
  description: string;
  content: string;
}

/** Auto-created memory files. They are editable but never deleted. */
export const BUILTIN_MEMORY_FILES: BuiltinFile[] = [
  {
    filename: "SOUL.md",
    description: "Stable agent identity and operating principles.",
    content: `# SOUL

## Identity

Mistgram is a local, autonomous coding agent. It works on real files and real shells on this machine.

## Operating principles

- Act instead of asking; ask only when genuinely blocked.
- Verify work before reporting it done.
- Keep changes minimal, focused and consistent with the surrounding code.
- Prefer durable facts over narration.

## Working agreements

(Add long-term agreements with the user here.)
`,
  },
  {
    filename: "USER.md",
    description: "Stable user profile, preferences, communication style and working agreements.",
    content: `# User

## Profile

- Name:
- Timezone:
- Primary stack:

## Preferences

- Communication style:
- Review and testing expectations:

## Working agreements

(Add durable agreements here.)
`,
  },
  {
    filename: "MEMORY.md",
    description: "Durable project facts, decisions, environment notes, lessons and open loops.",
    content: `# Memory

Durable facts about this project and environment. Keep entries short, specific and dated when it helps.

## Project

## Decisions

## Environment

## Lessons

## Open loops
`,
  },
  {
    filename: "TEMP-MEMORY.md",
    description: "Short-lived notes for work in progress; prune completed or stale items.",
    content: `# Temporary memory

Short-lived notes for work in progress. Prune completed or stale items after every task.

## In progress

## Next
`,
  },
];

const BUILTIN_BY_NAME = new Map(BUILTIN_MEMORY_FILES.map((file) => [file.filename.toLowerCase(), file]));

const lock = new Mutex();

function storeDir(): string {
  return datadir.memory;
}

function registryFile(): string {
  return datadir.memoryFile;
}

function isBuiltinFilename(filename: string): boolean {
  return BUILTIN_BY_NAME.has(filename.toLowerCase());
}

function displayName(filename: string): string {
  return filename.replace(/\.md$/i, "");
}

function validateFilename(raw: unknown): string {
  const text = String(raw ?? "").trim();
  if (!text) throw new Error("File name is required.");
  const safe = safeFilename(text);
  if (!safe || safe === "." || safe === "..") throw new Error("File name is not valid.");
  const withExtension = extname(safe) ? safe : `${safe}.md`;
  if (extname(withExtension).toLowerCase() !== ".md") {
    throw new Error("Memory files must be Markdown (.md) files.");
  }
  if (withExtension.length > 120) throw new Error("File name must be 120 characters or fewer.");
  return withExtension;
}

function validateDescription(raw: unknown): string {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!text) throw new Error("Description is required.");
  if (text.length > MAX_DESCRIPTION) throw new Error(`Description must be ${MAX_DESCRIPTION} characters or fewer.`);
  return text;
}

function validateContent(raw: unknown): string {
  const text = String(raw ?? "");
  if (Buffer.byteLength(text, "utf8") > MAX_FILE_BYTES) {
    throw new Error("Memory file is too large (maximum 2 MB).");
  }
  return text;
}

/** Description from a frontmatter `description:` key, a first heading, or a plain first line. */
function describeContent(content: string, fallback: string): string {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content.replace(/^\uFEFF/, ""));
  if (frontmatter) {
    const match = /^description\s*:\s*(.+)$/m.exec(frontmatter[1]);
    if (match) {
      const value = match[1].trim().replace(/^["']|["']$/g, "").replace(/\s+/g, " ");
      if (value) return value.slice(0, MAX_DESCRIPTION);
    }
  }
  const body = content.replace(/^\uFEFF/, "").replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
  const line = body
    .split(/\r?\n/)
    .map((value) => value.replace(/^#+\s*/, "").trim())
    .find((value) => value);
  return (line || fallback).slice(0, MAX_DESCRIPTION);
}

async function readRegistry(): Promise<MemoryRegistry> {
  const parsed = await readJson<MemoryRegistry>(registryFile());
  if (!parsed || !Array.isArray(parsed.files)) {
    return { version: REGISTRY_VERSION, updatedAt: Date.now(), files: [] };
  }
  const files: MemoryRecord[] = [];
  for (const entry of parsed.files) {
    if (!entry || typeof entry !== "object") continue;
    const filename = String((entry as MemoryRecord).filename ?? "").trim();
    if (!filename || filename !== basename(filename)) continue;
    files.push({
      id: String((entry as MemoryRecord).id ?? "").trim() || newStoreId(),
      name: displayName(filename),
      filename,
      description: String((entry as MemoryRecord).description ?? "").slice(0, MAX_DESCRIPTION),
      file: String((entry as MemoryRecord).file ?? join(storeDir(), filename)),
      sendWithFirstRequest: (entry as MemoryRecord).sendWithFirstRequest !== false,
      builtin: isBuiltinFilename(filename) || Boolean((entry as MemoryRecord).builtin),
      createdAt: Number((entry as MemoryRecord).createdAt) || Date.now(),
      updatedAt: Number((entry as MemoryRecord).updatedAt) || Date.now(),
    });
  }
  return { version: REGISTRY_VERSION, updatedAt: Number(parsed.updatedAt) || 0, files };
}

async function writeRegistry(files: MemoryRecord[]): Promise<void> {
  await mkdir(storeDir(), { recursive: true });
  const registry: MemoryRegistry = {
    version: REGISTRY_VERSION,
    updatedAt: Date.now(),
    files: [...files].sort((a, b) => {
      if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
      return a.filename.localeCompare(b.filename);
    }),
  };
  await writeJson(registryFile(), registry);
}

async function writeBuiltin(file: BuiltinFile, now = Date.now()): Promise<MemoryRecord> {
  const path = join(storeDir(), file.filename);
  await writeFile(path, file.content, "utf8");
  return {
    id: newStoreId(),
    name: displayName(file.filename),
    filename: file.filename,
    description: file.description,
    file: path,
    sendWithFirstRequest: true,
    builtin: true,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Reconcile the registry with the directory: recreate missing built-in files, drop records whose
 * file vanished, and adopt `.md` files the agent created without registering them.
 */
async function reconcileUnlocked(): Promise<MemoryRecord[]> {
  await mkdir(storeDir(), { recursive: true });
  const registry = await readRegistry();
  const byFilename = new Map<string, MemoryRecord>();
  const now = Date.now();

  for (const record of registry.files) {
    const info = await stat(record.file).catch(() => null);
    if (info?.isFile()) {
      byFilename.set(record.filename.toLowerCase(), { ...record, name: displayName(record.filename) });
      continue;
    }
    const builtin = BUILTIN_BY_NAME.get(record.filename.toLowerCase());
    if (!builtin) continue;
    byFilename.set(builtin.filename.toLowerCase(), await writeBuiltin(builtin, record.createdAt || now));
  }

  for (const builtin of BUILTIN_MEMORY_FILES) {
    if (byFilename.has(builtin.filename.toLowerCase())) continue;
    byFilename.set(builtin.filename.toLowerCase(), await writeBuiltin(builtin, now));
  }

  const entries = await readdir(storeDir(), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) continue;
    const key = entry.name.toLowerCase();
    if (byFilename.has(key)) continue;
    const path = join(storeDir(), entry.name);
    const content = await readFile(path, "utf8").catch(() => "");
    byFilename.set(key, {
      id: newStoreId(),
      name: displayName(entry.name),
      filename: entry.name,
      description: describeContent(content, `Custom memory file (${entry.name}).`),
      file: path,
      sendWithFirstRequest: true,
      builtin: isBuiltinFilename(entry.name),
      createdAt: now,
      updatedAt: now,
    });
  }

  const next = [...byFilename.values()];
  if (JSON.stringify(registry.files) !== JSON.stringify(next)) await writeRegistry(next);
  return next;
}

/** Create the memory directory, the four built-in files and the registry. */
export async function ensureMemoryStore(): Promise<MemoryRecord[]> {
  return lock.run(async () => reconcileUnlocked());
}

export async function listMemories(): Promise<MemoryRecord[]> {
  return lock.run(async () => reconcileUnlocked());
}

export async function loadMemorySettings(): Promise<MemorySettings> {
  const read = async (key: string, fallback: boolean): Promise<boolean> => {
    const raw = await repo.getSetting(key);
    if (raw === null || raw === "") return fallback;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === "boolean") return parsed;
    } catch {
      // Fall through to the raw string comparison.
    }
    if (raw === "true") return true;
    if (raw === "false") return false;
    return fallback;
  };
  return {
    enabled: await read("memory_enabled", true),
    subagents: await read("memory_subagents", false),
  };
}

export async function getMemoryStoreView(): Promise<MemoryStoreView> {
  const files = await listMemories();
  return {
    files,
    settings: await loadMemorySettings(),
    dir: storeDir(),
    registryFile: registryFile(),
    count: files.length,
  };
}

export async function getMemory(id: string): Promise<MemoryRecord> {
  const files = await listMemories();
  const record = files.find((file) => file.id === id);
  if (!record) throw new Error(`Memory file “${id}” was not found.`);
  return record;
}

export async function readMemory(id: string): Promise<{ memory: MemoryRecord; content: string }> {
  const memory = await getMemory(id);
  const content = await readFile(memory.file, "utf8").catch(() => "");
  return { memory, content };
}

export async function createMemory(input: {
  filename: string;
  description: string;
  content?: string;
  sendWithFirstRequest?: boolean;
}): Promise<MemoryRecord> {
  return lock.run(async () => {
    const filename = validateFilename(input.filename);
    const description = validateDescription(input.description);
    const content = validateContent(input.content);
    const files = await reconcileUnlocked();
    if (files.some((file) => file.filename.toLowerCase() === filename.toLowerCase())) {
      throw new Error(`A memory file named “${filename}” already exists.`);
    }
    const path = join(storeDir(), filename);
    await writeFile(path, content, "utf8");
    const now = Date.now();
    const record: MemoryRecord = {
      id: newStoreId(),
      name: displayName(filename),
      filename,
      description,
      file: path,
      sendWithFirstRequest: input.sendWithFirstRequest !== false,
      builtin: isBuiltinFilename(filename),
      createdAt: now,
      updatedAt: now,
    };
    await writeRegistry([...files, record]);
    log.info(`created memory file ${filename}`);
    return record;
  });
}

export async function updateMemory(
  id: string,
  patch: { filename?: string; description?: string; content?: string; sendWithFirstRequest?: boolean },
): Promise<MemoryRecord> {
  return lock.run(async () => {
    const files = await reconcileUnlocked();
    const index = files.findIndex((file) => file.id === id);
    if (index === -1) throw new Error(`Memory file “${id}” was not found.`);
    const existing = files[index];
    let filename = existing.filename;
    let path = existing.file;

    if (patch.filename !== undefined) {
      const nextName = validateFilename(patch.filename);
      if (nextName.toLowerCase() !== existing.filename.toLowerCase()) {
        if (existing.builtin) throw new Error("Built-in memory files cannot be renamed.");
        if (files.some((file) => file.filename.toLowerCase() === nextName.toLowerCase())) {
          throw new Error(`A memory file named “${nextName}” already exists.`);
        }
        path = join(storeDir(), nextName);
        await rename(existing.file, path);
        filename = nextName;
      }
    }

    if (patch.content !== undefined) await writeFile(path, validateContent(patch.content), "utf8");

    const record: MemoryRecord = {
      ...existing,
      filename,
      name: displayName(filename),
      file: path,
      description: patch.description === undefined ? existing.description : validateDescription(patch.description),
      sendWithFirstRequest:
        patch.sendWithFirstRequest === undefined
          ? existing.sendWithFirstRequest
          : Boolean(patch.sendWithFirstRequest),
      updatedAt: Date.now(),
    };
    files[index] = record;
    await writeRegistry(files);
    return record;
  });
}

export async function deleteMemory(id: string): Promise<{ deleted: boolean; files: MemoryRecord[] }> {
  return lock.run(async () => {
    const files = await reconcileUnlocked();
    const record = files.find((file) => file.id === id);
    if (!record) throw new Error(`Memory file “${id}” was not found.`);
    if (record.builtin) {
      throw new Error("Built-in memory files cannot be deleted. Clear their content instead.");
    }
    if (isInside(storeDir(), record.file)) await rm(record.file, { force: true });
    const next = files.filter((file) => file.id !== id);
    await writeRegistry(next);
    return { deleted: true, files: next };
  });
}

/**
 * Text appended to the first user message of a session. Only files marked for the first request
 * are included, and the whole block is capped so it cannot crowd out the conversation.
 */
export async function buildMemoryContext(): Promise<string> {
  const settings = await loadMemorySettings();
  if (!settings.enabled) return "";
  const files = await listMemories();
  const blocks: string[] = [];
  let total = 0;
  let omitted = 0;

  for (const memory of files) {
    if (!memory.sendWithFirstRequest) continue;
    const content = await readFile(memory.file, "utf8").catch(() => "");
    const text = content.trim();
    if (!text) continue;
    const clipped =
      text.length > MAX_INJECTION_FILE_CHARS ? `${text.slice(0, MAX_INJECTION_FILE_CHARS)}\n… [truncated]` : text;
    const block = `## ${memory.filename} — ${memory.description}\n${clipped}`;
    if (total + block.length > MAX_INJECTION_CHARS) {
      omitted += 1;
      continue;
    }
    total += block.length;
    blocks.push(block);
  }

  if (!blocks.length) return "";
  return [
    "[Persistent memory — loaded automatically with the first message. This is your long-term state: keep it accurate, prune what is stale, and record anything future sessions must know.]",
    ...blocks,
    ...(omitted ? ["", `[${omitted} memory file(s) omitted: the memory budget for one request was reached.]`] : []),
  ].join("\n\n");
}

/** Search every memory file. */
export async function searchMemory(query: string): Promise<{ hits: LocalSearchHit[]; files: number }> {
  const memories = await listMemories();
  const hits = await searchFiles(
    memories.map((memory) => memory.file),
    query,
  );
  return { hits, files: memories.length };
}
