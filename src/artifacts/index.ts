import { copyFile, mkdir, open, readFile, readdir, rm, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { datadir } from "../datadir/index.ts";
import { publish } from "../session/bus.ts";
import { Mutex } from "../util/async.ts";
import { looksBinary } from "../util/fs.ts";
import { createLogger } from "../util/logger.ts";
import { isFile, isInside, newStoreId, readJson, safeFilename, STORE_ID_PATTERN, writeJson } from "../util/store.ts";

const log = createLogger("artifacts");
const REGISTRY_VERSION = 1;
const MAX_BYTES = 25 * 1024 * 1024;

export const ARTIFACT_TYPES = [
  "markdown",
  "code_file",
  "text",
  "html",
  "csv",
  "json",
  "docs",
  "design",
  "slides",
] as const;

export type ArtifactType = (typeof ARTIFACT_TYPES)[number];

export interface ArtifactRecord {
  id: string;
  title: string;
  description: string;
  type: ArtifactType;
  /** Absolute path to the stored file inside .mistgram/artifacts/<id>/. */
  file: string;
  filename: string;
  size: number;
  createdAt: number;
  updatedAt: number;
}

export interface ArtifactRegistry {
  version: number;
  updatedAt: number;
  artifacts: ArtifactRecord[];
}

export interface ArtifactsStatus {
  artifacts: ArtifactRecord[];
  artifactsDir: string;
  artifactsFile: string;
  count: number;
}

const lock = new Mutex();

const MEDIA_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".ico", ".tif", ".tiff", ".avif", ".heic", ".heif",
  ".mp4", ".m4v", ".mov", ".avi", ".mkv", ".webm", ".mpg", ".mpeg", ".wmv", ".flv", ".3gp",
  ".mp3", ".wav", ".flac", ".ogg", ".oga", ".aac", ".m4a", ".opus", ".wma", ".aiff", ".mid", ".midi",
]);

export function artifactsDir(): string {
  return join(datadir.path, "artifacts");
}

export function artifactsFile(): string {
  return join(artifactsDir(), "artifacts.json");
}

export function isMediaPath(path: string): boolean {
  return MEDIA_EXTENSIONS.has(extname(path).toLowerCase());
}

export function inferArtifactType(filename: string): ArtifactType {
  const ext = extname(filename).toLowerCase();
  if (ext === ".md" || ext === ".mdx") return "markdown";
  if (ext === ".html" || ext === ".htm") return "html";
  if (ext === ".csv" || ext === ".tsv") return "csv";
  if (ext === ".json") return "json";
  if ([".txt", ".log", ".yaml", ".yml", ".xml"].includes(ext)) return "text";
  return "code_file";
}

function normalizeRecord(entry: unknown): ArtifactRecord | null {
  if (!entry || typeof entry !== "object") return null;
  const value = entry as Record<string, unknown>;
  const id = String(value.id ?? "").trim();
  if (!STORE_ID_PATTERN.test(id)) return null;
  const file = String(value.file ?? "").trim();
  if (!file) return null;
  const type = ARTIFACT_TYPES.includes(value.type as ArtifactType) ? (value.type as ArtifactType) : inferArtifactType(file);
  const size = Number(value.size ?? 0);
  const createdAt = Number(value.createdAt ?? Date.now());
  const updatedAt = Number(value.updatedAt ?? createdAt);
  return {
    id,
    title: String(value.title ?? basename(file)).slice(0, 200),
    description: String(value.description ?? "").slice(0, 1000),
    type,
    file,
    filename: String(value.filename ?? basename(file)),
    size: Number.isFinite(size) ? size : 0,
    createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now(),
  };
}

async function writeRegistryUnlocked(records: ArtifactRecord[]): Promise<void> {
  await mkdir(artifactsDir(), { recursive: true });
  const registry: ArtifactRegistry = {
    version: REGISTRY_VERSION,
    updatedAt: Date.now(),
    artifacts: [...records].toSorted((a, b) => b.updatedAt - a.updatedAt),
  };
  await writeJson(artifactsFile(), registry);
}

async function ensureStoreUnlocked(): Promise<void> {
  await mkdir(artifactsDir(), { recursive: true });
  if (!(await isFile(artifactsFile()))) {
    await writeRegistryUnlocked([]);
    return;
  }
  const parsed = await readJson<unknown>(artifactsFile());
  const valid =
    Array.isArray(parsed) ||
    (parsed !== null && typeof parsed === "object" && Array.isArray((parsed as { artifacts?: unknown }).artifacts));
  if (!valid) {
    log.warn("artifacts.json was invalid; recreating it");
    await writeRegistryUnlocked([]);
  }
}

async function readRegistryUnlocked(): Promise<ArtifactRecord[]> {
  await ensureStoreUnlocked();
  const parsed = await readJson<ArtifactRegistry | ArtifactRecord[]>(artifactsFile());
  const list = Array.isArray(parsed) ? parsed : parsed?.artifacts ?? [];
  const records = new Map<string, ArtifactRecord>();
  for (const entry of list) {
    const record = normalizeRecord(entry);
    if (record) records.set(record.id, record);
  }
  return [...records.values()];
}

/** Drop rows whose file vanished and recover artifact folders that are missing from the registry. */
async function reconcileUnlocked(): Promise<ArtifactRecord[]> {
  const records = await readRegistryUnlocked();
  const kept: ArtifactRecord[] = [];
  for (const record of records) {
    const info = await stat(record.file).catch(() => null);
    if (!info?.isFile()) continue;
    kept.push({ ...record, size: info.size, filename: basename(record.file) });
  }

  const known = new Set(kept.map((record) => record.id));
  const entries = await readdir(artifactsDir(), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !STORE_ID_PATTERN.test(entry.name) || known.has(entry.name)) continue;
    const directory = join(artifactsDir(), entry.name);
    const files = (await readdir(directory, { withFileTypes: true }).catch(() => [])).filter((file) => file.isFile());
    const file = files[0];
    if (!file) continue;
    const full = join(directory, file.name);
    const info = await stat(full).catch(() => null);
    if (!info?.isFile()) continue;
    const now = Date.now();
    kept.push({
      id: entry.name,
      title: file.name,
      description: "Recovered from disk.",
      type: inferArtifactType(file.name),
      file: full,
      filename: file.name,
      size: info.size,
      createdAt: now,
      updatedAt: now,
    });
  }

  const next = kept.toSorted((a, b) => b.updatedAt - a.updatedAt);
  if (JSON.stringify(records) !== JSON.stringify(next)) await writeRegistryUnlocked(next);
  return next;
}

function validateTitle(title: string): string {
  const value = String(title ?? "").trim();
  if (!value) throw new Error("Artifact title is required.");
  if (value.length > 200) throw new Error("Artifact title must be 200 characters or fewer.");
  return value;
}

function validateDescription(description: string): string {
  const value = String(description ?? "").trim();
  if (!value) throw new Error("Artifact description is required.");
  if (value.length > 1000) throw new Error("Artifact description must be 1000 characters or fewer.");
  return value;
}

export async function ensureArtifactsStore(): Promise<ArtifactRecord[]> {
  return lock.run(async () => reconcileUnlocked());
}

export async function listArtifacts(): Promise<ArtifactRecord[]> {
  return lock.run(async () => reconcileUnlocked());
}

export async function getArtifactsStatus(): Promise<ArtifactsStatus> {
  return lock.run(async () => {
    const artifacts = await reconcileUnlocked();
    return {
      artifacts,
      artifactsDir: artifactsDir(),
      artifactsFile: artifactsFile(),
      count: artifacts.length,
    };
  });
}

export async function getArtifact(id: string): Promise<ArtifactRecord> {
  return lock.run(async () => {
    const records = await reconcileUnlocked();
    const record = records.find((value) => value.id === id);
    if (!record) throw new Error(`Artifact “${id}” was not found.`);
    return record;
  });
}

export async function readArtifactContent(id: string): Promise<{ artifact: ArtifactRecord; content: string }> {
  return lock.run(async () => {
    const records = await reconcileUnlocked();
    const record = records.find((value) => value.id === id);
    if (!record) throw new Error(`Artifact “${id}” was not found.`);
    const info = await stat(record.file).catch(() => null);
    if (!info?.isFile()) throw new Error(`Artifact file is missing: ${record.file}`);
    if (info.size > MAX_BYTES) throw new Error("Artifact is too large to display as text.");
    return { artifact: record, content: await readFile(record.file, "utf8") };
  });
}

export async function saveArtifactFromPath(input: {
  filePath: string;
  title: string;
  description: string;
  type: ArtifactType;
}): Promise<ArtifactRecord> {
  return lock.run(async () => {
    const title = validateTitle(input.title);
    const description = validateDescription(input.description);
    if (!ARTIFACT_TYPES.includes(input.type)) throw new Error(`Unsupported artifact type: ${input.type}`);
    if (isMediaPath(input.filePath)) {
      throw new Error("Images, video and audio cannot be saved as artifacts. Save text, code, HTML, CSV, JSON or documents.");
    }
    const source = resolve(input.filePath);
    const info = await stat(source).catch(() => null);
    if (!info?.isFile()) throw new Error(`Artifact file was not found: ${source}`);
    if (info.size > MAX_BYTES) throw new Error(`Artifact is too large (${info.size} bytes). Maximum is ${MAX_BYTES} bytes.`);
    if (isInside(artifactsDir(), source)) throw new Error("That file is already stored in the artifacts directory.");
    const handle = await open(source, "r");
    try {
      const probe = Buffer.alloc(8000);
      const { bytesRead } = await handle.read(probe, 0, probe.length, 0);
      if (looksBinary(probe.subarray(0, bytesRead))) {
        throw new Error("Binary files cannot be saved as artifacts. Save text, code, HTML, CSV, JSON or documents.");
      }
    } finally {
      await handle.close();
    }

    await ensureStoreUnlocked();
    const records = await readRegistryUnlocked();
    const id = newStoreId();
    const filename = safeFilename(basename(source));
    const directory = join(artifactsDir(), id);
    const target = join(directory, filename);
    await mkdir(directory, { recursive: true });
    try {
      await copyFile(source, target);
      const now = Date.now();
      const record: ArtifactRecord = {
        id,
        title,
        description,
        type: input.type,
        file: target,
        filename,
        size: info.size,
        createdAt: now,
        updatedAt: now,
      };
      await writeRegistryUnlocked([record, ...records]);
      publish({ type: "assets", asset: "artifacts", id });
      return record;
    } catch (err) {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  });
}

export async function updateArtifact(
  id: string,
  patch: { title?: string; description?: string },
): Promise<ArtifactRecord> {
  return lock.run(async () => {
    const records = await reconcileUnlocked();
    const record = records.find((value) => value.id === id);
    if (!record) throw new Error(`Artifact “${id}” was not found.`);
    const updated: ArtifactRecord = {
      ...record,
      title: patch.title === undefined ? record.title : validateTitle(patch.title),
      description: patch.description === undefined ? record.description : validateDescription(patch.description),
      updatedAt: Date.now(),
    };
    await writeRegistryUnlocked(records.map((value) => (value.id === id ? updated : value)));
    publish({ type: "assets", asset: "artifacts", id });
    return updated;
  });
}

export async function deleteArtifact(id: string): Promise<{ deleted: boolean; artifacts: ArtifactRecord[] }> {
  return lock.run(async () => {
    const records = await reconcileUnlocked();
    const record = records.find((value) => value.id === id);
    if (!record) throw new Error(`Artifact “${id}” was not found.`);
    const directory = join(artifactsDir(), id);
    if (isInside(artifactsDir(), directory) && resolve(directory) !== resolve(artifactsDir())) {
      await rm(directory, { recursive: true, force: true });
    } else {
      await rm(record.file, { force: true });
    }
    const next = records.filter((value) => value.id !== id);
    await writeRegistryUnlocked(next);
    publish({ type: "assets", asset: "artifacts", id });
    return { deleted: true, artifacts: next };
  });
}

export async function findArtifactByPath(filePath: string): Promise<ArtifactRecord | null> {
  const target = resolve(filePath);
  return lock.run(async () => {
    const records = await reconcileUnlocked();
    return records.find((record) => resolve(record.file) === target) ?? null;
  });
}
