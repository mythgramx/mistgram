/** Filesystem layout for daemon state. Lives next to the app data so a backup of `.mistgram/` keeps it. */

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

export interface DaemonPaths {
  root: string;
  dir: string;
  logs: string;
  serverLog: string;
  supervisorLog: string;
  bootLog: string;
  statusFile: string;
  lockFile: string;
  heartbeatFile: string;
}

export function resolveRoot(value?: string | null): string {
  return resolve(value || process.env.MISTGRAM_ROOT || process.cwd());
}

export function daemonPaths(root = resolveRoot()): DaemonPaths {
  const dir = join(root, ".mistgram", "daemon");
  const logs = join(dir, "logs");
  return {
    root,
    dir,
    logs,
    serverLog: join(logs, "server.log"),
    supervisorLog: join(logs, "supervisor.log"),
    bootLog: join(logs, "boot.log"),
    statusFile: join(dir, "status.json"),
    lockFile: join(dir, "supervisor.lock"),
    heartbeatFile: join(dir, "heartbeat"),
  };
}

export function ensureDaemonDirs(paths: DaemonPaths): void {
  mkdirSync(paths.dir, { recursive: true });
  mkdirSync(paths.logs, { recursive: true });
}
