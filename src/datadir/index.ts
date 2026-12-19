import { cpSync, existsSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Mistgram datadir. Created next to where the user started the application:
 *   <cwd>/.mistgram/{db,uploads,skills,cache,logs}
 * MISTGRAM_ROOT overrides the root (useful when the launcher runs from another folder).
 */
const ROOT = resolve(process.env.MISTGRAM_ROOT ?? process.env.MYTHGRAM_ROOT ?? process.cwd());
const DATA_DIR = join(ROOT, ".mistgram");
const LEGACY_DATA_DIR = join(ROOT, ".mythgram");
const DATABASE_FILE = join(DATA_DIR, "db", "mistgram.sqlite");
const LEGACY_DATABASE_FILE = join(DATA_DIR, "db", "mythgram.sqlite");

export const datadir = {
  root: ROOT,
  path: DATA_DIR,
  db: join(DATA_DIR, "db"),
  uploads: join(DATA_DIR, "uploads"),
  cache: join(DATA_DIR, "cache"),
  logs: join(DATA_DIR, "logs"),
  skills: join(DATA_DIR, "skills"),
  skillsFile: join(DATA_DIR, "skills", "skills.json"),
  artifacts: join(DATA_DIR, "artifacts"),
  artifactsFile: join(DATA_DIR, "artifacts", "artifacts.json"),
  attachedFiles: join(DATA_DIR, "attached-files"),
  channels: join(DATA_DIR, "channels"),
  memory: join(DATA_DIR, "memory"),
  memoryFile: join(DATA_DIR, "memory", "memory.json"),
  knowledge: join(DATA_DIR, "knowledge"),
  knowledgeFile: join(DATA_DIR, "knowledge", "knowledge.json"),
  slides: join(DATA_DIR, "slides"),
  slidesFile: join(DATA_DIR, "slides", "slides.json"),
  todos: join(DATA_DIR, "todos"),
  designs: join(DATA_DIR, "designs"),
  designsFile: join(DATA_DIR, "designs", "designs.json"),
  subAgents: join(DATA_DIR, "sub-agent"),
  subAgentsFile: join(DATA_DIR, "sub-agent", "sub-agent.json"),
  subAgentsOutput: join(DATA_DIR, "sub-agent", "output"),
  acpAgents: join(DATA_DIR, "acp-agents"),
  acpOutput: join(DATA_DIR, "acp-agents", "output"),
  customAgents: join(DATA_DIR, "custom-agent"),
  customAgentsFile: join(DATA_DIR, "custom-agent", "custom-agent.json"),
  composioCacheFile: join(DATA_DIR, "cache", "composio-toolkits.json"),
  lsp: join(DATA_DIR, "lsp"),
  lspFile: join(DATA_DIR, "lsp", "lsp.json"),
  databaseFile: DATABASE_FILE,
  defaultWorkspace: ROOT,
};

function migrateLegacyDataDir(): void {
  if (!existsSync(LEGACY_DATA_DIR)) return;
  if (!existsSync(DATA_DIR)) {
    try {
      renameSync(LEGACY_DATA_DIR, DATA_DIR);
      return;
    } catch {
      // Cross-device or permission failure: keep the legacy folder and copy its contents.
      cpSync(LEGACY_DATA_DIR, DATA_DIR, { recursive: true, force: false, errorOnExist: false });
      return;
    }
  }
  // Both exist (for example after an interrupted migration): fill in missing entries only.
  for (const entry of readdirSync(LEGACY_DATA_DIR)) {
    const target = join(DATA_DIR, entry);
    if (!existsSync(target)) cpSync(join(LEGACY_DATA_DIR, entry), target, { recursive: true, force: false });
  }
}

function migrateLegacyDatabase(): void {
  if (existsSync(DATABASE_FILE)) return;
  for (const legacyDb of [LEGACY_DATABASE_FILE, join(LEGACY_DATA_DIR, "db", "mythgram.sqlite")]) {
    if (!existsSync(legacyDb)) continue;
    for (const suffix of ["", "-wal", "-shm"]) {
      const from = legacyDb + suffix;
      const to = DATABASE_FILE + suffix;
      if (existsSync(from) && !existsSync(to)) renameSync(from, to);
    }
    return;
  }
}

export function ensureDatadir(): void {
  migrateLegacyDataDir();
  for (const dir of [
    DATA_DIR,
    datadir.db,
    datadir.uploads,
    datadir.cache,
    datadir.logs,
    datadir.skills,
    datadir.artifacts,
    datadir.attachedFiles,
    datadir.memory,
    datadir.knowledge,
    datadir.slides,
    datadir.todos,
    datadir.designs,
    datadir.subAgents,
    datadir.subAgentsOutput,
    datadir.acpAgents,
    datadir.acpOutput,
    datadir.customAgents,
    datadir.lsp,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  migrateLegacyDatabase();
}
