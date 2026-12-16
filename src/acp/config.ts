import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/**
 * Bridge between the app and the ACP process.
 *
 * Editors spawn `npx --yes mistgram` from an arbitrary project folder, so the ACP agent cannot
 * guess where the app keeps its database. The app writes this file on boot and whenever the ACP
 * settings change; the ACP process reads it to reuse the same providers, keys and models.
 */
export interface AcpConfig {
  version: 1;
  /** Folder that contains `.mistgram/`. */
  root: string;
  dataDir: string;
  /** Default workspace for ACP sessions that do not send a `cwd`. */
  workspace: string;
  /** Custom agent name, or null for the default agent. */
  agent: string | null;
  providerId: string | null;
  modelId: string | null;
  updatedAt: number;
}

export function acpConfigPath(): string {
  const explicit = process.env.MISTGRAM_ACP_CONFIG;
  if (explicit) return resolve(explicit);
  return join(homedir(), ".mistgram", "acp.json");
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export function readAcpConfig(path = acpConfigPath()): AcpConfig | null {
  const raw = readJson(path);
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const root = asString(data.root);
  if (!root) return null;
  return {
    version: 1,
    root,
    dataDir: asString(data.dataDir) ?? join(root, ".mistgram"),
    workspace: asString(data.workspace) ?? root,
    agent: asString(data.agent),
    providerId: asString(data.providerId),
    modelId: asString(data.modelId),
    updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : 0,
  };
}

export function writeAcpConfig(config: Omit<AcpConfig, "version" | "updatedAt">, path = acpConfigPath()): AcpConfig {
  const next: AcpConfig = { version: 1, updatedAt: Date.now(), ...config };
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  renameSync(temp, path);
  return next;
}

export interface ResolvedAcpRoot {
  root: string;
  dataDir: string;
  source: "env" | "config" | "workspace" | "home";
  configFile: string;
}

function hasDatabase(root: string): boolean {
  return existsSync(join(root, ".mistgram", "db", "mistgram.sqlite"));
}

/** Nearest ancestor (including `from`) that already holds an app database. */
function findWorkspaceRoot(from: string): string | null {
  let dir = resolve(from);
  while (true) {
    if (hasDatabase(dir)) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Where the ACP process finds the app data, in order: `MISTGRAM_ROOT`, the config file the app
 * wrote, an app database above the editor's working directory, then `~/.mistgram`.
 */
export function resolveAcpRoot(cwd = process.cwd()): ResolvedAcpRoot {
  const configFile = acpConfigPath();
  const envRoot = asString(process.env.MISTGRAM_ROOT);
  if (envRoot) {
    const root = resolve(envRoot);
    return { root, dataDir: join(root, ".mistgram"), source: "env", configFile };
  }
  const config = readAcpConfig(configFile);
  if (config && existsSync(config.dataDir)) {
    return { root: config.root, dataDir: config.dataDir, source: "config", configFile };
  }
  const workspaceRoot = findWorkspaceRoot(cwd);
  if (workspaceRoot) {
    return { root: workspaceRoot, dataDir: join(workspaceRoot, ".mistgram"), source: "workspace", configFile };
  }
  if (config) {
    return { root: config.root, dataDir: config.dataDir, source: "config", configFile };
  }
  const home = join(homedir(), ".mistgram");
  return { root: home, dataDir: home, source: "home", configFile };
}
