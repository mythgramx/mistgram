import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { datadir } from "../datadir/index.ts";
import { ALL_TOOLS } from "../tools/index.ts";
import { TEAM_TOOL_NAMES } from "../teams/types.ts";
import { Mutex } from "../util/async.ts";
import { createLogger } from "../util/logger.ts";
import { readJson, writeJson } from "../util/store.ts";
import type { CustomAgentRecord, CustomAgentView } from "./types.ts";

const log = createLogger("customagents");
const NAME_PATTERN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const MAX_NAME = 70;
const MAX_DESCRIPTION = 300;
const REGISTRY_VERSION = 1;
const PROMPT_FILE = "system-prompt.md";

interface CustomAgentRegistry {
  version: number;
  updatedAt: number;
  customAgents: CustomAgentRecord[];
}

const lock = new Mutex();

function storeDir(): string {
  return datadir.customAgents;
}

function registryFile(): string {
  return datadir.customAgentsFile;
}

function agentDir(name: string): string {
  return join(storeDir(), name);
}

function promptFile(name: string): string {
  return join(agentDir(name), PROMPT_FILE);
}

function validateName(raw: string): string {
  const name = String(raw ?? "").trim();
  if (!name) throw new Error("Custom agent name is required.");
  if (name.length > MAX_NAME) throw new Error(`Custom agent name must be ${MAX_NAME} characters or fewer.`);
  if (!NAME_PATTERN.test(name)) {
    throw new Error(
      "Custom agent name must use lowercase letters, digits and single hyphens or underscores (for example: code-reviewer).",
    );
  }
  return name;
}

function validateDescription(raw: string): string {
  const description = String(raw ?? "").trim();
  if (!description) throw new Error("Custom agent description is required.");
  if (description.length > MAX_DESCRIPTION) {
    throw new Error(`Custom agent description must be ${MAX_DESCRIPTION} characters or fewer.`);
  }
  return description;
}

function validatePrompt(raw: string): string {
  const prompt = String(raw ?? "").trim();
  if (!prompt) throw new Error("Custom agent system prompt is required.");
  return prompt;
}

function sanitizeTools(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const known = new Set(ALL_TOOLS.map((tool) => tool.name));
  return [
    ...new Set(
      raw
        .map((value) => String(value ?? "").trim())
        .filter((name) => known.has(name) && !TEAM_TOOL_NAMES.has(name)),
    ),
  ];
}

export function defaultCustomAgentTools(): string[] {
  return ALL_TOOLS.map((tool) => tool.name).filter((name) => !TEAM_TOOL_NAMES.has(name));
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function isDirectory(path: string): Promise<boolean> {
  const info = await stat(path).catch(() => null);
  return info?.isDirectory() ?? false;
}

function toView(record: CustomAgentRecord): CustomAgentView {
  return {
    ...record,
    directory: agentDir(record.name),
    systemPromptFile: promptFile(record.name),
  };
}

async function readRegistry(): Promise<CustomAgentRegistry> {
  const parsed = await readJson<CustomAgentRegistry>(registryFile());
  if (!parsed || !Array.isArray(parsed.customAgents)) {
    return { version: REGISTRY_VERSION, updatedAt: Date.now(), customAgents: [] };
  }
  const customAgents: CustomAgentRecord[] = [];
  for (const entry of parsed.customAgents) {
    if (!entry || typeof entry !== "object") continue;
    const name = String((entry as CustomAgentRecord).name ?? "").trim();
    if (!NAME_PATTERN.test(name) || name.length > MAX_NAME) continue;
    customAgents.push({
      name,
      description: String((entry as CustomAgentRecord).description ?? "").slice(0, MAX_DESCRIPTION),
      tools: sanitizeTools((entry as CustomAgentRecord).tools),
      systemPromptPath: String((entry as CustomAgentRecord).systemPromptPath ?? promptFile(name)),
      createdAt: Number((entry as CustomAgentRecord).createdAt) || Date.now(),
      updatedAt: Number((entry as CustomAgentRecord).updatedAt) || Date.now(),
    });
  }
  return {
    version: parsed.version ?? REGISTRY_VERSION,
    updatedAt: parsed.updatedAt ?? Date.now(),
    customAgents,
  };
}

async function writeRegistry(registry: CustomAgentRegistry): Promise<void> {
  await mkdir(storeDir(), { recursive: true });
  registry.version = REGISTRY_VERSION;
  registry.updatedAt = Date.now();
  await writeJson(registryFile(), registry);
}

async function ensureStoreUnlocked(): Promise<void> {
  await mkdir(storeDir(), { recursive: true });
  if (!(await stat(registryFile()).catch(() => null))) {
    await writeRegistry({ version: REGISTRY_VERSION, updatedAt: Date.now(), customAgents: [] });
  }
}

/** Create the store directory and registry on boot, reconciling folders on disk. */
export async function ensureCustomAgentStore(): Promise<CustomAgentView[]> {
  return lock.run(async () => {
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    const known = new Set(registry.customAgents.map((entry) => entry.name));
    const entries = await readdir(storeDir(), { withFileTypes: true }).catch(() => []);
    let changed = false;
    for (const entry of entries) {
      if (!entry.isDirectory() || !NAME_PATTERN.test(entry.name) || known.has(entry.name)) continue;
      const file = promptFile(entry.name);
      if (!(await stat(file).catch(() => null))) continue;
      registry.customAgents.push({
        name: entry.name,
        description: "",
        tools: defaultCustomAgentTools(),
        systemPromptPath: file,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      known.add(entry.name);
      changed = true;
    }
    if (changed) await writeRegistry(registry);
    return registry.customAgents.sort((a, b) => a.name.localeCompare(b.name)).map(toView);
  });
}

export async function listCustomAgents(): Promise<CustomAgentView[]> {
  return lock.run(async () => {
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    return registry.customAgents.sort((a, b) => a.name.localeCompare(b.name)).map(toView);
  });
}

export async function getCustomAgent(name: string): Promise<CustomAgentView> {
  const wanted = validateName(name);
  const agents = await listCustomAgents();
  const found = agents.find((agent) => agent.name === wanted);
  if (!found) throw new Error(`Custom agent “${wanted}” was not found.`);
  return found;
}

export async function readCustomAgentPrompt(name: string): Promise<string> {
  const agent = await getCustomAgent(name);
  try {
    return await readFile(agent.systemPromptFile, "utf8");
  } catch {
    throw new Error(`Could not read the system prompt for “${agent.name}” at ${agent.systemPromptFile}.`);
  }
}

export async function createCustomAgent(input: {
  name: string;
  description: string;
  systemPrompt: string;
  tools?: string[];
}): Promise<CustomAgentView> {
  return lock.run(async () => {
    const name = validateName(input.name);
    const description = validateDescription(input.description);
    const systemPrompt = validatePrompt(input.systemPrompt);
    const tools = input.tools === undefined ? defaultCustomAgentTools() : sanitizeTools(input.tools);
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    if (registry.customAgents.some((entry) => entry.name === name)) {
      throw new Error(`A custom agent named “${name}” already exists. Choose another name or edit it.`);
    }
    const directory = agentDir(name);
    await mkdir(directory, { recursive: true });
    const file = promptFile(name);
    await writeFile(file, systemPrompt.endsWith("\n") ? systemPrompt : `${systemPrompt}\n`, "utf8");
    const now = Date.now();
    const record: CustomAgentRecord = {
      name,
      description,
      tools,
      systemPromptPath: file,
      createdAt: now,
      updatedAt: now,
    };
    registry.customAgents.push(record);
    await writeRegistry(registry);
    log.info(`created custom agent ${name} (${tools.length} tools)`);
    return toView(record);
  });
}

export async function updateCustomAgent(
  name: string,
  patch: { description?: string; systemPrompt?: string; tools?: string[]; newName?: string },
): Promise<CustomAgentView> {
  return lock.run(async () => {
    const current = validateName(name);
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    const index = registry.customAgents.findIndex((entry) => entry.name === current);
    if (index === -1) throw new Error(`Custom agent “${current}” was not found.`);
    const existing = registry.customAgents[index];
    const nextName = patch.newName ? validateName(patch.newName) : current;
    if (nextName !== current && registry.customAgents.some((entry) => entry.name === nextName)) {
      throw new Error(`A custom agent named “${nextName}” already exists.`);
    }
    const description = patch.description === undefined ? existing.description : validateDescription(patch.description);
    const tools = patch.tools === undefined ? existing.tools : sanitizeTools(patch.tools);
    const systemPrompt = patch.systemPrompt === undefined ? null : validatePrompt(patch.systemPrompt);

    let directory = agentDir(current);
    if (nextName !== current) {
      const target = agentDir(nextName);
      if (await isDirectory(target)) throw new Error(`Folder for “${nextName}” already exists.`);
      await rename(directory, target);
      directory = target;
    }

    const file = join(directory, PROMPT_FILE);
    if (systemPrompt !== null) {
      await writeFile(file, systemPrompt.endsWith("\n") ? systemPrompt : `${systemPrompt}\n`, "utf8");
    } else if (!(await stat(file).catch(() => null))) {
      await writeFile(file, `${existing.description}\n`, "utf8");
    }

    const record: CustomAgentRecord = {
      ...existing,
      name: nextName,
      description,
      tools,
      systemPromptPath: file,
      updatedAt: Date.now(),
    };
    registry.customAgents[index] = record;
    await writeRegistry(registry);
    return toView(record);
  });
}

export async function deleteCustomAgent(name: string): Promise<void> {
  return lock.run(async () => {
    const wanted = validateName(name);
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    const index = registry.customAgents.findIndex((entry) => entry.name === wanted);
    if (index === -1) throw new Error(`Custom agent “${wanted}” was not found.`);
    registry.customAgents.splice(index, 1);
    await writeRegistry(registry);
    const directory = agentDir(wanted);
    if (isInside(storeDir(), directory)) await rm(directory, { recursive: true, force: true });
  });
}

export function customAgentsDir(): string {
  return storeDir();
}

export function customAgentsRegistryFile(): string {
  return registryFile();
}
