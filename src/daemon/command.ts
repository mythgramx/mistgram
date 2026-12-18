/** Resolve how to start the server: Node plus the tsx loader, so TypeScript runs without a build step. */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

export function serverEntry(root: string): string {
  return join(root, "src", "server", "index.ts");
}

export function daemonEntry(root: string): string {
  return join(root, "src", "daemon", "index.ts");
}

/**
 * Locate the tsx ESM loader. Loading it with `node --import <loader>` keeps one process per entry
 * point: no CLI wrapper between the supervisor and the server, so signals and exit codes are direct.
 */
export function resolveTsxLoader(root: string): string {
  let dir = HERE;
  for (let depth = 0; depth < 8; depth += 1) {
    const pkg = join(dir, "node_modules", "tsx", "package.json");
    if (existsSync(pkg)) {
      const candidate = join(dirname(pkg), "dist", "loader.mjs");
      if (existsSync(candidate)) return candidate;
      try {
        const parsed = JSON.parse(readFileSync(pkg, "utf8")) as { exports?: Record<string, string> };
        const exported = parsed.exports?.["."];
        if (typeof exported === "string") {
          const resolved = resolve(dirname(pkg), exported);
          if (existsSync(resolved)) return resolved;
        }
      } catch {
        // Try the next candidate.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  throw new Error(
    "tsx was not found. Run `npm install` in the project root so the daemon can start the server.",
  );
}

/** `node --import <tsx loader> <entry>` — the daemon and the server both run as a single process. */
export function nodeArgs(root: string, entry: string, extra: string[] = []): string[] {
  return ["--import", resolveTsxLoader(root), entry, ...extra];
}

export function serverCommand(root: string): { command: string; args: string[] } {
  return { command: process.execPath, args: nodeArgs(root, serverEntry(root)) };
}

/** Node >= 22.5 is required by `node:sqlite`. */
export function nodeVersion(): { version: string; ok: boolean } {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  return { version: process.versions.node, ok: major > 22 || (major === 22 && minor >= 5) };
}
