/** Single-instance lock, atomic status record and heartbeat file. */

import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { isAlive } from "./proc.ts";
import type { DaemonPaths } from "./paths.ts";
import type { DaemonStatus } from "./types.ts";

export interface LockInfo {
  pid: number;
  startedAt: number;
  root: string;
  /** Unique per supervisor instance, so two supervisors in one process still exclude each other. */
  owner?: string;
}

export function readLock(paths: DaemonPaths): LockInfo | null {
  try {
    if (!existsSync(paths.lockFile)) return null;
    const parsed = JSON.parse(readFileSync(paths.lockFile, "utf8")) as Partial<LockInfo>;
    if (typeof parsed.pid !== "number" || parsed.pid <= 0) return null;
    return { pid: parsed.pid, startedAt: parsed.startedAt ?? 0, root: parsed.root ?? paths.root, owner: parsed.owner };
  } catch {
    return null;
  }
}

/**
 * Atomic single-instance lock. A lock whose pid is gone is stale and gets replaced, so a crash or a
 * power cut never blocks the next start.
 */
export function acquireLock(
  paths: DaemonPaths,
  owner = "",
): { ok: true } | { ok: false; pid: number } {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(paths.lockFile, "wx", 0o600);
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now(), root: paths.root, owner }));
      } finally {
        closeSync(fd);
      }
      return { ok: true };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const existing = readLock(paths);
      if (existing && isAlive(existing.pid) && existing.owner !== owner) {
        return { ok: false, pid: existing.pid };
      }
      rmSync(paths.lockFile, { force: true });
    }
  }
  return { ok: false, pid: readLock(paths)?.pid ?? 0 };
}

/** Release only a lock this owner created. */
export function releaseLock(paths: DaemonPaths, owner = ""): void {
  const existing = readLock(paths);
  if (existing && existing.owner !== owner) return;
  rmSync(paths.lockFile, { force: true });
}

/** Remove the lock regardless of who owns it (used by `daemon stop` / `uninstall`). */
export function clearLock(paths: DaemonPaths): void {
  rmSync(paths.lockFile, { force: true });
}

export function readStatus(paths: DaemonPaths): DaemonStatus | null {
  try {
    if (!existsSync(paths.statusFile)) return null;
    return JSON.parse(readFileSync(paths.statusFile, "utf8")) as DaemonStatus;
  } catch {
    return null;
  }
}

export function writeStatus(paths: DaemonPaths, status: DaemonStatus): void {
  try {
    const temp = `${paths.statusFile}.tmp`;
    writeFileSync(temp, JSON.stringify(status, null, 2));
    renameSync(temp, paths.statusFile);
  } catch {
    // Status is observability, never a reason to stop.
  }
}

export function writeHeartbeat(paths: DaemonPaths, status: DaemonStatus): void {
  try {
    writeFileSync(paths.heartbeatFile, JSON.stringify({ at: status.updatedAt, state: status.state, pid: status.pid }));
  } catch {
    // Ignored.
  }
}

export function readHeartbeat(paths: DaemonPaths): { at: number; state: string; pid: number } | null {
  try {
    if (!existsSync(paths.heartbeatFile)) return null;
    return JSON.parse(readFileSync(paths.heartbeatFile, "utf8"));
  } catch {
    return null;
  }
}
