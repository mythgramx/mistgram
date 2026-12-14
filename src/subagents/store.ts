import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { datadir } from "../datadir/index.ts";
import { Mutex } from "../util/async.ts";
import { createLogger } from "../util/logger.ts";
import { readJson, writeJson } from "../util/store.ts";
import type { SubAgentRecord, SubAgentView } from "./types.ts";

const log = createLogger("subagents");
const NAME_PATTERN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const MAX_NAME = 70;
const MAX_DESCRIPTION = 300;
const REGISTRY_VERSION = 1;
const PROMPT_FILE = "system-prompt.md";

interface SubAgentRegistry {
  version: number;
  updatedAt: number;
  subAgents: SubAgentRecord[];
}

const lock = new Mutex();

function storeDir(): string {
  return datadir.subAgents;
}

function registryFile(): string {
  return datadir.subAgentsFile;
}

function agentDir(name: string): string {
  return join(storeDir(), name);
}

function promptFile(name: string): string {
  return join(agentDir(name), PROMPT_FILE);
}

function validateName(raw: string): string {
  const name = String(raw ?? "").trim();
  if (!name) throw new Error("Sub-agent name is required.");
  if (name.length > MAX_NAME) throw new Error(`Sub-agent name must be ${MAX_NAME} characters or fewer.`);
  if (!NAME_PATTERN.test(name)) {
    throw new Error(
      "Sub-agent name must use lowercase letters, digits and single hyphens or underscores (for example: web-researcher).",
    );
  }
  return name;
}

function validateDescription(raw: string): string {
  const description = String(raw ?? "").trim();
  if (!description) throw new Error("Sub-agent description is required.");
  if (description.length > MAX_DESCRIPTION) {
    throw new Error(`Sub-agent description must be ${MAX_DESCRIPTION} characters or fewer.`);
  }
  return description;
}

function validatePrompt(raw: string): string {
  const prompt = String(raw ?? "").trim();
  if (!prompt) throw new Error("Sub-agent system prompt is required.");
  return prompt;
}

function sanitizeTools(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((value) => String(value ?? "").trim()).filter(Boolean))];
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function isDirectory(path: string): Promise<boolean> {
  const info = await stat(path).catch(() => null);
  return info?.isDirectory() ?? false;
}

function toView(record: SubAgentRecord): SubAgentView {
  return {
    ...record,
    directory: agentDir(record.name),
    systemPromptFile: promptFile(record.name),
  };
}

async function readRegistry(): Promise<SubAgentRegistry> {
  const parsed = await readJson<SubAgentRegistry>(registryFile());
  if (!parsed || !Array.isArray(parsed.subAgents)) {
    return { version: REGISTRY_VERSION, updatedAt: Date.now(), subAgents: [] };
  }
  const subAgents: SubAgentRecord[] = [];
  for (const entry of parsed.subAgents) {
    if (!entry || typeof entry !== "object") continue;
    const name = String((entry as SubAgentRecord).name ?? "").trim();
    if (!NAME_PATTERN.test(name) || name.length > MAX_NAME) continue;
    subAgents.push({
      name,
      description: String((entry as SubAgentRecord).description ?? "").slice(0, MAX_DESCRIPTION),
      tools: sanitizeTools((entry as SubAgentRecord).tools),
      systemPromptPath: String((entry as SubAgentRecord).systemPromptPath ?? promptFile(name)),
      createdAt: Number((entry as SubAgentRecord).createdAt) || Date.now(),
      updatedAt: Number((entry as SubAgentRecord).updatedAt) || Date.now(),
    });
  }
  return { version: parsed.version ?? REGISTRY_VERSION, updatedAt: parsed.updatedAt ?? Date.now(), subAgents };
}

async function writeRegistry(registry: SubAgentRegistry): Promise<void> {
  await mkdir(storeDir(), { recursive: true });
  registry.version = REGISTRY_VERSION;
  registry.updatedAt = Date.now();
  await writeJson(registryFile(), registry);
}

async function ensureStoreUnlocked(): Promise<void> {
  await mkdir(storeDir(), { recursive: true });
  if (!(await stat(registryFile()).catch(() => null))) {
    await writeRegistry({ version: REGISTRY_VERSION, updatedAt: Date.now(), subAgents: [] });
  }
}

/** Create the store directory and registry on boot, reconciling folders on disk. */
export async function ensureSubAgentStore(): Promise<SubAgentView[]> {
  return lock.run(async () => {
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    const known = new Set(registry.subAgents.map((entry) => entry.name));
    const entries = await readdir(storeDir(), { withFileTypes: true }).catch(() => []);
    let changed = false;
    for (const entry of entries) {
      if (!entry.isDirectory() || !NAME_PATTERN.test(entry.name) || known.has(entry.name)) continue;
      const file = promptFile(entry.name);
      if (!(await stat(file).catch(() => null))) continue;
      registry.subAgents.push({
        name: entry.name,
        description: "",
        tools: [],
        systemPromptPath: file,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      known.add(entry.name);
      changed = true;
    }
    if (changed) await writeRegistry(registry);
    return registry.subAgents.sort((a, b) => a.name.localeCompare(b.name)).map(toView);
  });
}

export async function listSubAgents(): Promise<SubAgentView[]> {
  return lock.run(async () => {
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    return registry.subAgents.sort((a, b) => a.name.localeCompare(b.name)).map(toView);
  });
}

export async function getSubAgent(name: string): Promise<SubAgentView> {
  const wanted = validateName(name);
  const agents = await listSubAgents();
  const found = agents.find((agent) => agent.name === wanted);
  if (!found) throw new Error(`Sub-agent “${wanted}” was not found. Use list_sub_agents to see available agents.`);
  return found;
}

export async function readSubAgentPrompt(name: string): Promise<string> {
  const agent = await getSubAgent(name);
  try {
    return await readFile(agent.systemPromptFile, "utf8");
  } catch {
    throw new Error(`Could not read the system prompt for “${agent.name}” at ${agent.systemPromptFile}.`);
  }
}

export async function createSubAgent(input: {
  name: string;
  description: string;
  systemPrompt: string;
  tools?: string[];
}): Promise<SubAgentView> {
  return lock.run(async () => {
    const name = validateName(input.name);
    const description = validateDescription(input.description);
    const systemPrompt = validatePrompt(input.systemPrompt);
    const tools = sanitizeTools(input.tools);
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    if (registry.subAgents.some((entry) => entry.name === name)) {
      throw new Error(`A sub-agent named “${name}” already exists. Choose another name or edit it on the Sub-agents page.`);
    }
    const directory = agentDir(name);
    await mkdir(directory, { recursive: true });
    const file = promptFile(name);
    await writeFile(file, systemPrompt.endsWith("\n") ? systemPrompt : `${systemPrompt}\n`, "utf8");
    const now = Date.now();
    const record: SubAgentRecord = {
      name,
      description,
      tools,
      systemPromptPath: file,
      createdAt: now,
      updatedAt: now,
    };
    registry.subAgents.push(record);
    await writeRegistry(registry);
    log.info(`created sub-agent ${name} (${tools.length} tools)`);
    return toView(record);
  });
}

export async function updateSubAgent(
  name: string,
  patch: { description?: string; systemPrompt?: string; tools?: string[]; newName?: string },
): Promise<SubAgentView> {
  return lock.run(async () => {
    const current = validateName(name);
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    const index = registry.subAgents.findIndex((entry) => entry.name === current);
    if (index === -1) throw new Error(`Sub-agent “${current}” was not found.`);
    const existing = registry.subAgents[index];
    const nextName = patch.newName ? validateName(patch.newName) : current;
    if (nextName !== current && registry.subAgents.some((entry) => entry.name === nextName)) {
      throw new Error(`A sub-agent named “${nextName}” already exists.`);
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

    const record: SubAgentRecord = {
      ...existing,
      name: nextName,
      description,
      tools,
      systemPromptPath: file,
      updatedAt: Date.now(),
    };
    registry.subAgents[index] = record;
    await writeRegistry(registry);
    return toView(record);
  });
}

export async function deleteSubAgent(name: string): Promise<void> {
  return lock.run(async () => {
    const wanted = validateName(name);
    await ensureStoreUnlocked();
    const registry = await readRegistry();
    const index = registry.subAgents.findIndex((entry) => entry.name === wanted);
    if (index === -1) throw new Error(`Sub-agent “${wanted}” was not found.`);
    registry.subAgents.splice(index, 1);
    await writeRegistry(registry);
    const directory = agentDir(wanted);
    if (isInside(storeDir(), directory)) await rm(directory, { recursive: true, force: true });
  });
}

export function subAgentOutputPath(name: string, runId: string): string {
  return join(datadir.subAgentsOutput, validateName(name), `${runId}.md`);
}

export async function writeSubAgentOutput(input: {
  name: string;
  runId: string;
  task: string;
  output: string;
  error?: string | null;
}): Promise<string> {
  const file = subAgentOutputPath(input.name, input.runId);
  await mkdir(dirname(file), { recursive: true });
  const body = [
    `# Sub-agent: ${input.name}`,
    "",
    `- Run: ${input.runId}`,
    `- Finished: ${new Date().toISOString()}`,
    `- Status: ${input.error ? "error" : "done"}`,
    "",
    "## Task",
    "",
    input.task,
    "",
    "## Output",
    "",
    input.error ? `Error: ${input.error}` : input.output,
    "",
  ].join("\n");
  await writeFile(file, body, "utf8");
  return file;
}

export function subAgentsDir(): string {
  return storeDir();
}

export function subAgentsRegistryFile(): string {
  return registryFile();
}
