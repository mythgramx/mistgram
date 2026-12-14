import { copyFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { datadir } from "../datadir/index.ts";
import { publish } from "../session/bus.ts";
import { Mutex } from "../util/async.ts";
import { createLogger } from "../util/logger.ts";
import { isFile, isInside, newStoreId, readJson, safeFilename, STORE_ID_PATTERN, writeJson } from "../util/store.ts";

const log = createLogger("slides");
const REGISTRY_VERSION = 1;

export interface SlideRecord {
  id: string;
  number: number;
  title: string;
  /** Absolute path to the slide HTML file inside the project folder. */
  file: string;
  filename: string;
  size: number;
  createdAt: number;
}

export interface SlideProject {
  id: string;
  name: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  slides: SlideRecord[];
}

export interface SlidesRegistry {
  version: number;
  updatedAt: number;
  projects: SlideProject[];
}

export interface SlidesStatus {
  projects: SlideProject[];
  slidesDir: string;
  slidesFile: string;
  count: number;
}

const lock = new Mutex();

export function slidesDir(): string {
  return join(datadir.path, "slides");
}

export function slidesFile(): string {
  return join(slidesDir(), "slides.json");
}

function projectFile(id: string): string {
  return join(slidesDir(), id, "project.json");
}

function isHtml(path: string): boolean {
  return [".html", ".htm"].includes(extname(path).toLowerCase());
}

function normalizeSlide(entry: unknown): SlideRecord | null {
  if (!entry || typeof entry !== "object") return null;
  const value = entry as Record<string, unknown>;
  const id = String(value.id ?? "").trim();
  const file = String(value.file ?? "").trim();
  if (!STORE_ID_PATTERN.test(id) || !file) return null;
  const number = Number(value.number ?? 1);
  const size = Number(value.size ?? 0);
  const createdAt = Number(value.createdAt ?? Date.now());
  return {
    id,
    number: Number.isFinite(number) && number > 0 ? Math.floor(number) : 1,
    title: String(value.title ?? `Slide ${number}`).slice(0, 200),
    file,
    filename: String(value.filename ?? basename(file)),
    size: Number.isFinite(size) ? size : 0,
    createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
  };
}

function normalizeProject(entry: unknown): SlideProject | null {
  if (!entry || typeof entry !== "object") return null;
  const value = entry as Record<string, unknown>;
  const id = String(value.id ?? "").trim();
  if (!STORE_ID_PATTERN.test(id)) return null;
  const slides = Array.isArray(value.slides)
    ? value.slides.map(normalizeSlide).filter((slide): slide is SlideRecord => Boolean(slide))
    : [];
  const createdAt = Number(value.createdAt ?? Date.now());
  const updatedAt = Number(value.updatedAt ?? createdAt);
  return {
    id,
    name: String(value.name ?? "Untitled slides").slice(0, 200),
    description: String(value.description ?? "").slice(0, 1000),
    createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now(),
    slides: slides.toSorted((a, b) => a.number - b.number),
  };
}

async function writeRegistryUnlocked(projects: SlideProject[]): Promise<void> {
  await mkdir(slidesDir(), { recursive: true });
  const registry: SlidesRegistry = {
    version: REGISTRY_VERSION,
    updatedAt: Date.now(),
    projects: [...projects].toSorted((a, b) => b.updatedAt - a.updatedAt),
  };
  await writeJson(slidesFile(), registry);
  for (const project of registry.projects) {
    await writeJson(projectFile(project.id), project).catch(() => {});
  }
}

async function ensureStoreUnlocked(): Promise<void> {
  await mkdir(slidesDir(), { recursive: true });
  if (!(await isFile(slidesFile()))) {
    await writeRegistryUnlocked([]);
    return;
  }
  const parsed = await readJson<unknown>(slidesFile());
  const valid =
    Array.isArray(parsed) ||
    (parsed !== null && typeof parsed === "object" && Array.isArray((parsed as { projects?: unknown }).projects));
  if (!valid) {
    log.warn("slides.json was invalid; recreating it");
    await writeRegistryUnlocked([]);
  }
}

async function readRegistryUnlocked(): Promise<SlideProject[]> {
  await ensureStoreUnlocked();
  const parsed = await readJson<SlidesRegistry | SlideProject[]>(slidesFile());
  const list = Array.isArray(parsed) ? parsed : parsed?.projects ?? [];
  const projects = new Map<string, SlideProject>();
  for (const entry of list) {
    const project = normalizeProject(entry);
    if (project) projects.set(project.id, project);
  }
  return [...projects.values()];
}

async function reconcileUnlocked(): Promise<SlideProject[]> {
  const projects = await readRegistryUnlocked();
  const kept: SlideProject[] = [];
  for (const project of projects) {
    const slides: SlideRecord[] = [];
    for (const slide of project.slides) {
      const info = await stat(slide.file).catch(() => null);
      if (!info?.isFile()) continue;
      slides.push({ ...slide, size: info.size, filename: basename(slide.file) });
    }
    if (!slides.length) continue;
    kept.push({ ...project, slides });
  }

  const known = new Set(kept.map((project) => project.id));
  const entries = await readdir(slidesDir(), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !STORE_ID_PATTERN.test(entry.name) || known.has(entry.name)) continue;
    const snapshot = await readJson<SlideProject>(projectFile(entry.name));
    const project = normalizeProject(snapshot);
    if (!project) continue;
    const slides: SlideRecord[] = [];
    for (const slide of project.slides) {
      const info = await stat(slide.file).catch(() => null);
      if (info?.isFile()) slides.push({ ...slide, size: info.size });
    }
    if (slides.length) kept.push({ ...project, slides });
  }

  const next = kept.toSorted((a, b) => b.updatedAt - a.updatedAt);
  if (JSON.stringify(projects) !== JSON.stringify(next)) await writeRegistryUnlocked(next);
  return next;
}

function validateName(name: string): string {
  const value = String(name ?? "").trim();
  if (!value) throw new Error("Slide project name is required.");
  if (value.length > 200) throw new Error("Slide project name must be 200 characters or fewer.");
  return value;
}

function renumber(project: SlideProject): SlideProject {
  return { ...project, slides: project.slides.map((slide, index) => ({ ...slide, number: index + 1 })) };
}

async function copySlideFile(sourcePath: string, destination: string): Promise<{ size: number }> {
  const source = resolve(sourcePath);
  const info = await stat(source).catch(() => null);
  if (!info?.isFile()) throw new Error(`Slide HTML file was not found: ${source}`);
  if (!isHtml(source)) throw new Error(`Slide must be an HTML file: ${source}`);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(source, destination);
  return { size: info.size };
}

export async function ensureSlidesStore(): Promise<SlideProject[]> {
  return lock.run(async () => reconcileUnlocked());
}

export async function listSlideProjects(): Promise<SlideProject[]> {
  return lock.run(async () => reconcileUnlocked());
}

export async function getSlidesStatus(): Promise<SlidesStatus> {
  return lock.run(async () => {
    const projects = await reconcileUnlocked();
    return { projects, slidesDir: slidesDir(), slidesFile: slidesFile(), count: projects.length };
  });
}

export async function getSlideProject(id: string): Promise<SlideProject> {
  return lock.run(async () => {
    const projects = await reconcileUnlocked();
    const project = projects.find((value) => value.id === id);
    if (!project) throw new Error(`Slide project “${id}” was not found.`);
    return project;
  });
}

export async function organizeSlides(input: {
  projectName: string;
  slides: { htmlFilePath: string; slideNumber: number }[];
}): Promise<SlideProject> {
  return lock.run(async () => {
    const name = validateName(input.projectName);
    if (!Array.isArray(input.slides) || !input.slides.length) throw new Error("At least one slide is required.");
    const numbers = new Set<number>();
    for (const slide of input.slides) {
      if (!Number.isInteger(slide.slideNumber) || slide.slideNumber < 1) {
        throw new Error(`Slide numbers must be positive integers (got: ${slide.slideNumber}).`);
      }
      if (numbers.has(slide.slideNumber)) throw new Error(`Duplicate slide number: ${slide.slideNumber}.`);
      numbers.add(slide.slideNumber);
    }

    await ensureStoreUnlocked();
    const projects = await readRegistryUnlocked();
    const id = newStoreId();
    const directory = join(slidesDir(), id);
    await mkdir(directory, { recursive: true });
    try {
      const ordered = [...input.slides].toSorted((a, b) => a.slideNumber - b.slideNumber);
      const slides: SlideRecord[] = [];
      for (const [index, slide] of ordered.entries()) {
        const filename = `slide-${String(index + 1).padStart(2, "0")}-${safeFilename(basename(slide.htmlFilePath))}`;
        const file = join(directory, filename);
        const { size } = await copySlideFile(slide.htmlFilePath, file);
        slides.push({
          id: newStoreId(),
          number: index + 1,
          title: `Slide ${index + 1}`,
          file,
          filename,
          size,
          createdAt: Date.now(),
        });
      }
      const now = Date.now();
      const project: SlideProject = {
        id,
        name,
        description: "",
        createdAt: now,
        updatedAt: now,
        slides,
      };
      await writeRegistryUnlocked([project, ...projects]);
      publish({ type: "assets", asset: "slides", id });
      return project;
    } catch (err) {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  });
}

export async function manageSlides(input: {
  projectId: string;
  action: "delete_slide" | "replace_slide" | "change_slide_position" | "rename_slide_project" | "delete_slide_project";
  slideNumber?: number;
  htmlFilePath?: string;
  newPosition?: number;
  newProjectName?: string;
}): Promise<{ project: SlideProject | null; projects: SlideProject[]; message: string }> {
  return lock.run(async () => {
    const projects = await reconcileUnlocked();
    const project = projects.find((value) => value.id === input.projectId);
    if (!project) throw new Error(`Slide project “${input.projectId}” was not found.`);
    const replaceProject = (next: SlideProject) => {
      const list = projects.map((value) => (value.id === project.id ? next : value));
      return { next, list };
    };
    const requireSlide = (): { index: number; slide: SlideRecord } => {
      const index = project.slides.findIndex((slide) => slide.number === input.slideNumber);
      if (index < 0) throw new Error(`Slide ${input.slideNumber} was not found in this project.`);
      return { index, slide: project.slides[index] };
    };

    switch (input.action) {
      case "delete_slide": {
        const { index } = requireSlide();
        const removed = project.slides[index];
        const slides = project.slides.filter((_, i) => i !== index);
        await rm(removed.file, { force: true }).catch(() => {});
        const next = renumber({ ...project, slides, updatedAt: Date.now() });
        await writeRegistryUnlocked(replaceProject(next).list);
        publish({ type: "assets", asset: "slides", id: project.id });
        return { project: next, projects: replaceProject(next).list, message: `Deleted slide ${removed.number}.` };
      }
      case "replace_slide": {
        if (!input.htmlFilePath) throw new Error("html_file_path is required for replace_slide.");
        const { index, slide } = requireSlide();
        const { size } = await copySlideFile(input.htmlFilePath, slide.file);
        const slides = project.slides.map((value, i) =>
          i === index ? { ...value, size, filename: basename(slide.file) } : value,
        );
        const next = { ...project, slides, updatedAt: Date.now() };
        await writeRegistryUnlocked(replaceProject(next).list);
        publish({ type: "assets", asset: "slides", id: project.id });
        return { project: next, projects: replaceProject(next).list, message: `Replaced slide ${slide.number}.` };
      }
      case "change_slide_position": {
        const { index } = requireSlide();
        if (!Number.isInteger(input.newPosition) || (input.newPosition ?? 0) < 1) {
          throw new Error("new_position must be a positive integer.");
        }
        const target = Math.min(project.slides.length, input.newPosition!);
        const slides = [...project.slides];
        const [moved] = slides.splice(index, 1);
        slides.splice(target - 1, 0, moved);
        const next = renumber({ ...project, slides, updatedAt: Date.now() });
        await writeRegistryUnlocked(replaceProject(next).list);
        publish({ type: "assets", asset: "slides", id: project.id });
        return { project: next, projects: replaceProject(next).list, message: `Moved slide to position ${target}.` };
      }
      case "rename_slide_project": {
        const name = validateName(input.newProjectName ?? "");
        const next = { ...project, name, updatedAt: Date.now() };
        await writeRegistryUnlocked(replaceProject(next).list);
        publish({ type: "assets", asset: "slides", id: project.id });
        return { project: next, projects: replaceProject(next).list, message: `Renamed project to “${name}”.` };
      }
      case "delete_slide_project": {
        const directory = join(slidesDir(), project.id);
        if (isInside(slidesDir(), directory) && resolve(directory) !== resolve(slidesDir())) {
          await rm(directory, { recursive: true, force: true });
        }
        const list = projects.filter((value) => value.id !== project.id);
        await writeRegistryUnlocked(list);
        publish({ type: "assets", asset: "slides", id: project.id });
        return { project: null, projects: list, message: `Deleted project “${project.name}”.` };
      }
    }
  });
}

export async function renameSlideProject(id: string, name: string): Promise<SlideProject> {
  const result = await manageSlides({ projectId: id, action: "rename_slide_project", newProjectName: name });
  return result.project!;
}

export async function deleteSlideProject(id: string): Promise<{ deleted: boolean; projects: SlideProject[] }> {
  const result = await manageSlides({ projectId: id, action: "delete_slide_project" });
  return { deleted: true, projects: result.projects };
}

export async function getSlideFile(projectId: string, slideId: string): Promise<SlideRecord> {
  const project = await getSlideProject(projectId);
  const slide = project.slides.find((value) => value.id === slideId);
  if (!slide) throw new Error(`Slide “${slideId}” was not found.`);
  return slide;
}
