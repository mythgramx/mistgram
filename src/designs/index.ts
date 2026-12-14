import { copyFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { datadir } from "../datadir/index.ts";
import { publish } from "../session/bus.ts";
import { Mutex } from "../util/async.ts";
import { createLogger } from "../util/logger.ts";
import { isFile, isInside, newStoreId, readJson, safeFilename, STORE_ID_PATTERN, writeJson } from "../util/store.ts";

const log = createLogger("designs");
const REGISTRY_VERSION = 1;
const MAX_BYTES = 25 * 1024 * 1024;

export interface DesignRecord {
  id: string;
  name: string;
  description: string;
  /** Absolute path to the stored HTML file inside .mistgram/designs/<id>/. */
  file: string;
  filename: string;
  size: number;
  /** Original workspace path the design was presented from. */
  sourcePath: string;
  createdAt: number;
  updatedAt: number;
}

export interface DesignsRegistry {
  version: number;
  updatedAt: number;
  designs: DesignRecord[];
}

export interface DesignsStatus {
  designs: DesignRecord[];
  designsDir: string;
  designsFile: string;
  count: number;
}

const lock = new Mutex();

export function designsDir(): string {
  return join(datadir.path, "designs");
}

export function designsFile(): string {
  return join(designsDir(), "designs.json");
}

function normalizeRecord(entry: unknown): DesignRecord | null {
  if (!entry || typeof entry !== "object") return null;
  const value = entry as Record<string, unknown>;
  const id = String(value.id ?? "").trim();
  const file = String(value.file ?? "").trim();
  if (!STORE_ID_PATTERN.test(id) || !file) return null;
  const createdAt = Number(value.createdAt ?? Date.now());
  const updatedAt = Number(value.updatedAt ?? createdAt);
  const size = Number(value.size ?? 0);
  return {
    id,
    name: String(value.name ?? "Untitled design").slice(0, 200),
    description: String(value.description ?? "").slice(0, 1000),
    file,
    filename: String(value.filename ?? basename(file)),
    size: Number.isFinite(size) ? size : 0,
    sourcePath: String(value.sourcePath ?? ""),
    createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now(),
  };
}

async function writeRegistryUnlocked(records: DesignRecord[]): Promise<void> {
  await mkdir(designsDir(), { recursive: true });
  const registry: DesignsRegistry = {
    version: REGISTRY_VERSION,
    updatedAt: Date.now(),
    designs: [...records].toSorted((a, b) => b.updatedAt - a.updatedAt),
  };
  await writeJson(designsFile(), registry);
}

async function ensureStoreUnlocked(): Promise<void> {
  await mkdir(designsDir(), { recursive: true });
  if (!(await isFile(designsFile()))) {
    await writeRegistryUnlocked([]);
    return;
  }
  const parsed = await readJson<unknown>(designsFile());
  const valid =
    Array.isArray(parsed) ||
    (parsed !== null && typeof parsed === "object" && Array.isArray((parsed as { designs?: unknown }).designs));
  if (!valid) {
    log.warn("designs.json was invalid; recreating it");
    await writeRegistryUnlocked([]);
  }
}

async function readRegistryUnlocked(): Promise<DesignRecord[]> {
  await ensureStoreUnlocked();
  const parsed = await readJson<DesignsRegistry | DesignRecord[]>(designsFile());
  const list = Array.isArray(parsed) ? parsed : parsed?.designs ?? [];
  const records = new Map<string, DesignRecord>();
  for (const entry of list) {
    const record = normalizeRecord(entry);
    if (record) records.set(record.id, record);
  }
  return [...records.values()];
}

async function reconcileUnlocked(): Promise<DesignRecord[]> {
  const records = await readRegistryUnlocked();
  const kept: DesignRecord[] = [];
  for (const record of records) {
    const info = await stat(record.file).catch(() => null);
    if (!info?.isFile()) continue;
    kept.push({ ...record, size: info.size, filename: basename(record.file) });
  }

  const known = new Set(kept.map((record) => record.id));
  const entries = await readdir(designsDir(), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !STORE_ID_PATTERN.test(entry.name) || known.has(entry.name)) continue;
    const directory = join(designsDir(), entry.name);
    const files = (await readdir(directory, { withFileTypes: true }).catch(() => [])).filter((file) => file.isFile());
    const file = files[0];
    if (!file) continue;
    const full = join(directory, file.name);
    const info = await stat(full).catch(() => null);
    if (!info?.isFile()) continue;
    const now = Date.now();
    kept.push({
      id: entry.name,
      name: file.name.replace(/\.html?$/i, ""),
      description: "Recovered from disk.",
      file: full,
      filename: file.name,
      size: info.size,
      sourcePath: "",
      createdAt: now,
      updatedAt: now,
    });
  }

  const next = kept.toSorted((a, b) => b.updatedAt - a.updatedAt);
  if (JSON.stringify(records) !== JSON.stringify(next)) await writeRegistryUnlocked(next);
  return next;
}

export async function ensureDesignsStore(): Promise<DesignRecord[]> {
  return lock.run(async () => reconcileUnlocked());
}

export async function listDesigns(): Promise<DesignRecord[]> {
  return lock.run(async () => reconcileUnlocked());
}

export async function getDesignsStatus(): Promise<DesignsStatus> {
  return lock.run(async () => {
    const designs = await reconcileUnlocked();
    return { designs, designsDir: designsDir(), designsFile: designsFile(), count: designs.length };
  });
}

export async function getDesign(id: string): Promise<DesignRecord> {
  return lock.run(async () => {
    const records = await reconcileUnlocked();
    const record = records.find((value) => value.id === id);
    if (!record) throw new Error(`Design “${id}” was not found.`);
    return record;
  });
}

export async function getDesignBySourcePath(sourcePath: string): Promise<DesignRecord | null> {
  const target = resolve(sourcePath);
  return lock.run(async () => {
    const records = await reconcileUnlocked();
    return records.find((record) => record.sourcePath && resolve(record.sourcePath) === target) ?? null;
  });
}

/**
 * Copy a workspace HTML file into the designs store. Presenting the same source path again updates
 * the stored copy instead of creating a duplicate row.
 */
export async function saveDesignFromPath(input: {
  filePath: string;
  name?: string;
  description?: string;
}): Promise<DesignRecord> {
  return lock.run(async () => {
    const source = resolve(input.filePath);
    if (![".html", ".htm"].includes(extname(source).toLowerCase())) {
      throw new Error("Designs must be HTML files (.html or .htm).");
    }
    const info = await stat(source).catch(() => null);
    if (!info?.isFile()) throw new Error(`Design HTML file was not found: ${source}`);
    if (info.size > MAX_BYTES) throw new Error(`Design file is too large (${info.size} bytes).`);
    if (isInside(designsDir(), source)) throw new Error("That file is already stored in the designs directory.");

    await ensureStoreUnlocked();
    const records = await readRegistryUnlocked();
    const existing = records.find((record) => record.sourcePath && resolve(record.sourcePath) === source);
    const id = existing?.id ?? newStoreId();
    const directory = join(designsDir(), id);
    const filename = safeFilename(basename(source));
    const target = join(directory, filename);
    await mkdir(directory, { recursive: true });
    if (existing && existing.file !== target) await rm(existing.file, { force: true }).catch(() => {});
    await copyFile(source, target);
    const now = Date.now();
    const record: DesignRecord = {
      id,
      name: (input.name?.trim() || existing?.name || basename(source).replace(/\.html?$/i, "")).slice(0, 200),
      description: (input.description ?? existing?.description ?? "").slice(0, 1000),
      file: target,
      filename,
      size: info.size,
      sourcePath: source,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await writeRegistryUnlocked([record, ...records.filter((value) => value.id !== id)]);
    publish({ type: "assets", asset: "designs", id });
    return record;
  });
}

export async function updateDesign(
  id: string,
  patch: { name?: string; description?: string },
): Promise<DesignRecord> {
  return lock.run(async () => {
    const records = await reconcileUnlocked();
    const record = records.find((value) => value.id === id);
    if (!record) throw new Error(`Design “${id}” was not found.`);
    const name = patch.name === undefined ? record.name : String(patch.name).trim();
    if (!name) throw new Error("Design name is required.");
    const updated: DesignRecord = {
      ...record,
      name: name.slice(0, 200),
      description: (patch.description ?? record.description).slice(0, 1000),
      updatedAt: Date.now(),
    };
    await writeRegistryUnlocked(records.map((value) => (value.id === id ? updated : value)));
    publish({ type: "assets", asset: "designs", id });
    return updated;
  });
}

export async function deleteDesign(id: string): Promise<{ deleted: boolean; designs: DesignRecord[] }> {
  return lock.run(async () => {
    const records = await reconcileUnlocked();
    const record = records.find((value) => value.id === id);
    if (!record) throw new Error(`Design “${id}” was not found.`);
    const directory = join(designsDir(), id);
    if (isInside(designsDir(), directory) && resolve(directory) !== resolve(designsDir())) {
      await rm(directory, { recursive: true, force: true });
    } else {
      await rm(record.file, { force: true });
    }
    const next = records.filter((value) => value.id !== id);
    await writeRegistryUnlocked(next);
    publish({ type: "assets", asset: "designs", id });
    return { deleted: true, designs: next };
  });
}
