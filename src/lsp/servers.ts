import { accessSync, constants, existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, delimiter, dirname, extname, join, sep } from "node:path";
import { datadir } from "../datadir/index.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("lsp");

export interface LspServerConfig {
  id: string;
  command: string;
  args?: string[];
  /** Lower-case extensions including the dot, e.g. ".ts". */
  extensions?: string[];
  /** Exact file names, e.g. "Dockerfile". */
  filenames?: string[];
  /** Language id sent to the server, e.g. "typescript". */
  languageId?: string;
  /** Per-extension overrides of languageId. */
  languageIds?: Record<string, string>;
  /** Files whose presence marks the project root, e.g. "tsconfig.json" or "*.csproj". */
  rootMarkers?: string[];
  env?: Record<string, string>;
  enabled?: boolean;
}

const TS_EXTENSIONS = [".ts", ".mts", ".cts", ".tsx", ".js", ".mjs", ".cjs", ".jsx"];

/** Servers that are commonly installed globally; the first match by extension wins. */
export const DEFAULT_SERVERS: LspServerConfig[] = [
  {
    id: "typescript",
    command: "typescript-language-server",
    args: ["--stdio"],
    extensions: TS_EXTENSIONS,
    languageIds: {
      ".ts": "typescript",
      ".mts": "typescript",
      ".cts": "typescript",
      ".tsx": "typescriptreact",
      ".js": "javascript",
      ".mjs": "javascript",
      ".cjs": "javascript",
      ".jsx": "javascriptreact",
    },
    rootMarkers: ["tsconfig.json", "jsconfig.json", "package.json"],
  },
  {
    id: "python",
    command: "pyright-langserver",
    args: ["--stdio"],
    extensions: [".py", ".pyi"],
    languageId: "python",
    rootMarkers: ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", ".git"],
  },
  { id: "go", command: "gopls", extensions: [".go"], languageId: "go", rootMarkers: ["go.mod", ".git"] },
  { id: "rust", command: "rust-analyzer", extensions: [".rs"], languageId: "rust", rootMarkers: ["Cargo.toml"] },
  {
    id: "clangd",
    command: "clangd",
    extensions: [".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh"],
    languageId: "cpp",
    languageIds: { ".c": "c", ".h": "c" },
    rootMarkers: ["compile_commands.json", "CMakeLists.txt", ".clangd", ".git"],
  },
  {
    id: "java",
    command: "jdtls",
    extensions: [".java"],
    languageId: "java",
    rootMarkers: ["pom.xml", "build.gradle", "build.gradle.kts", ".git"],
  },
  {
    id: "csharp",
    command: "csharp-ls",
    extensions: [".cs"],
    languageId: "csharp",
    rootMarkers: ["*.csproj", "*.sln", ".git"],
  },
  { id: "ruby", command: "ruby-lsp", extensions: [".rb"], languageId: "ruby", rootMarkers: ["Gemfile", ".ruby-version"] },
  { id: "php", command: "intelephense", args: ["--stdio"], extensions: [".php"], languageId: "php", rootMarkers: ["composer.json"] },
  {
    id: "kotlin",
    command: "kotlin-language-server",
    extensions: [".kt", ".kts"],
    languageId: "kotlin",
    rootMarkers: ["build.gradle.kts", "settings.gradle.kts", "pom.xml"],
  },
  { id: "swift", command: "sourcekit-lsp", extensions: [".swift"], languageId: "swift", rootMarkers: ["Package.swift", ".git"] },
  { id: "lua", command: "lua-language-server", extensions: [".lua"], languageId: "lua", rootMarkers: [".luarc.json", ".git"] },
  { id: "zig", command: "zls", extensions: [".zig"], languageId: "zig", rootMarkers: ["build.zig"] },
  {
    id: "bash",
    command: "bash-language-server",
    args: ["start"],
    extensions: [".sh", ".bash", ".zsh"],
    languageId: "shellscript",
    rootMarkers: [".git"],
  },
  {
    id: "json",
    command: "vscode-json-language-server",
    args: ["--stdio"],
    extensions: [".json", ".jsonc"],
    languageId: "json",
    rootMarkers: ["package.json", ".git"],
  },
  { id: "yaml", command: "yaml-language-server", args: ["--stdio"], extensions: [".yaml", ".yml"], languageId: "yaml", rootMarkers: [".git"] },
];

const INSTALL_HINTS: Record<string, string> = {
  typescript: "npm install -g typescript-language-server typescript",
  python: "npm install -g pyright",
  go: "go install golang.org/x/tools/gopls@latest",
  rust: "rustup component add rust-analyzer",
  clangd: "install clangd (LLVM) and put it on PATH",
  java: "install eclipse.jdt.ls",
  csharp: "dotnet tool install --global csharp-ls",
  ruby: "gem install ruby-lsp",
  php: "npm install -g intelephense",
  kotlin: "install kotlin-language-server",
  swift: "install the Swift toolchain (sourcekit-lsp ships with it)",
  lua: "install lua-language-server",
  zig: "install zls",
  bash: "npm install -g bash-language-server",
  json: "npm install -g vscode-langservers-extracted",
  yaml: "npm install -g yaml-language-server",
};

export function lspConfigFile(): string {
  const override = process.env.MISTGRAM_LSP_CONFIG?.trim();
  return override ? override : join(datadir.path, "lsp", "lsp.json");
}

function isServerConfig(value: unknown): value is LspServerConfig {
  if (!value || typeof value !== "object") return false;
  const candidate = value as LspServerConfig;
  return typeof candidate.id === "string" && candidate.id.length > 0 && typeof candidate.command === "string" && candidate.command.length > 0;
}

/**
 * Built-in servers with `lsp.json` layered on top: a row with a known id replaces that default in
 * place, a new id is prepended so it wins extension matches, and `enabled: false` disables a default.
 */
export async function loadServerConfigs(): Promise<{ servers: LspServerConfig[]; configFile: string; warning?: string }> {
  const configFile = lspConfigFile();
  let warning: string | undefined;
  let custom: LspServerConfig[] = [];
  if (existsSync(configFile)) {
    try {
      const parsed = JSON.parse(await readFile(configFile, "utf8")) as { servers?: unknown };
      const rows = Array.isArray(parsed?.servers) ? parsed.servers : [];
      custom = rows.filter(isServerConfig);
      if (rows.length && custom.length !== rows.length) {
        warning = `${configFile}: ignored ${rows.length - custom.length} invalid server entries`;
      }
    } catch (err) {
      warning = `${configFile}: ${(err as Error).message}`;
      log.warn(`could not read the LSP config, using built-in servers: ${(err as Error).message}`);
    }
  }
  const byId = new Map(custom.map((server) => [server.id, server]));
  const merged: LspServerConfig[] = [];
  for (const server of DEFAULT_SERVERS) {
    const override = byId.get(server.id);
    merged.push(override ? { ...server, ...override } : server);
    byId.delete(server.id);
  }
  return { servers: [...byId.values(), ...merged].filter((server) => server.enabled !== false), configFile, warning };
}

export interface ResolvedServer {
  config: LspServerConfig;
  languageId: string;
  root: string;
}

export class NoServerError extends Error {
  constructor(filePath: string, configFile: string) {
    const ext = extname(filePath) || basename(filePath);
    super(`No LSP server is configured for ${ext} files. Add one to ${configFile}.`);
  }
}

export function matchServer(filePath: string, servers: LspServerConfig[]): LspServerConfig | null {
  const name = basename(filePath);
  const ext = extname(filePath).toLowerCase();
  return (
    servers.find((server) => (server.filenames ?? []).some((candidate) => candidate.toLowerCase() === name.toLowerCase())) ??
    servers.find((server) => (server.extensions ?? []).some((candidate) => candidate.toLowerCase() === ext)) ??
    null
  );
}

export function languageIdFor(config: LspServerConfig, filePath: string): string {
  return config.languageIds?.[extname(filePath).toLowerCase()] ?? config.languageId ?? "plaintext";
}

function hasMarker(dir: string, markers: string[]): boolean {
  for (const marker of markers) {
    if (existsSync(join(dir, marker))) return true;
    if (!marker.startsWith("*.")) continue;
    try {
      const suffix = marker.slice(1).toLowerCase();
      if (readdirSync(dir).some((entry) => entry.toLowerCase().endsWith(suffix))) return true;
    } catch {
      // unreadable directory: treat as no marker
    }
  }
  return false;
}

/** Walk up from the file until a root marker is found, never above the workspace root. */
export function findRoot(filePath: string, workspace: string, markers: string[]): string {
  if (!markers.length) return workspace;
  const stop = dirname(workspace);
  let dir = dirname(filePath);
  for (;;) {
    if (hasMarker(dir, markers)) return dir;
    if (dir === workspace || dir === stop) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return workspace;
}

export function resolveServer(filePath: string, workspace: string, servers: LspServerConfig[], configFile: string): ResolvedServer {
  const config = matchServer(filePath, servers);
  if (!config) throw new NoServerError(filePath, configFile);
  return {
    config,
    languageId: languageIdFor(config, filePath),
    root: findRoot(filePath, workspace, config.rootMarkers ?? []),
  };
}

/** PATH lookup so a missing binary fails with an install hint instead of an opaque spawn error. */
export function commandAvailable(command: string): boolean {
  if (command.includes("/") || command.includes(sep)) {
    try {
      accessSync(command, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
  const exts = process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      for (const candidate of ext ? [command + ext, command + ext.toLowerCase()] : [command]) {
        try {
          accessSync(join(dir, candidate), constants.X_OK);
          return true;
        } catch {
          // keep looking
        }
      }
    }
  }
  return false;
}

export function installHint(config: LspServerConfig): string {
  const hint = INSTALL_HINTS[config.id];
  return hint ? `Install it with: ${hint}` : `Install ${config.command}, or point the "${config.id}" entry at another binary in ${lspConfigFile()}.`;
}
