/** Process, port and power helpers. Every platform branch here is exercised on the three OSes we ship. */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { Socket } from "node:net";

export function isAlive(pid: number | null | undefined): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to another user.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** SIGTERM, wait, then SIGKILL. Windows maps both to a hard terminate. */
export async function terminate(pid: number, graceMs = 10_000): Promise<boolean> {
  if (!isAlive(pid)) return true;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return !isAlive(pid);
  }
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
  return !isAlive(pid);
}

function runQuiet(command: string, args: string[]): string {
  try {
    const result = spawnSync(command, args, { encoding: "utf8", timeout: 5000, windowsHide: true });
    if (result.error || typeof result.stdout !== "string") return "";
    return result.stdout;
  } catch {
    return "";
  }
}

function parsePids(output: string): number[] {
  const pids = new Set<number>();
  for (const match of output.matchAll(/\b(\d{2,7})\b/g)) {
    const pid = Number(match[1]);
    if (pid > 0) pids.add(pid);
  }
  return [...pids];
}

/** Pids listening on a TCP port, using whatever the platform provides. */
export function listenerPids(port: number): number[] {
  if (process.platform === "win32") {
    const output = runQuiet("netstat", ["-ano", "-p", "tcp"]);
    const pids = new Set<number>();
    for (const line of output.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 5) continue;
      const [proto, local, , state, pid] = parts;
      if (proto.toUpperCase() !== "TCP" || state !== "LISTENING") continue;
      if (!local.endsWith(`:${port}`)) continue;
      const value = Number(pid);
      if (value > 0) pids.add(value);
    }
    return [...pids];
  }

  const lsof = runQuiet("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]);
  const fromLsof = parsePids(lsof);
  if (fromLsof.length) return fromLsof;

  const ss = runQuiet("ss", ["-ltnp"]);
  if (ss) {
    const pids = new Set<number>();
    for (const line of ss.split(/\r?\n/)) {
      if (!new RegExp(`:${port}\\b`).test(line)) continue;
      for (const match of line.matchAll(/pid=(\d+)/g)) pids.add(Number(match[1]));
    }
    if (pids.size) return [...pids];
  }

  const netstat = runQuiet("netstat", ["-ltnp"]);
  if (netstat) {
    const pids = new Set<number>();
    for (const line of netstat.split(/\r?\n/)) {
      if (!new RegExp(`:${port}\\b`).test(line)) continue;
      const match = /(\d+)\//.exec(line);
      if (match) pids.add(Number(match[1]));
    }
    if (pids.size) return [...pids];
  }

  const fromFuser = parsePids(runQuiet("fuser", ["-n", "tcp", String(port)]));
  if (fromFuser.length) return fromFuser;

  if (process.platform === "linux") return linuxProcListenerPids(port);
  return [];
}

/**
 * Linux fallback that needs no external tools: match the listening socket inode from /proc/net/tcp
 * against the socket fds of every process. Minimal containers ship without lsof/ss/netstat.
 */
function linuxProcListenerPids(port: number): number[] {
  const inodes = new Set<string>();
  for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    let text = "";
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n").slice(1)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 10) continue;
      const local = parts[1] ?? "";
      const state = parts[3];
      const inode = parts[9];
      if (state !== "0A") continue;
      const portHex = local.split(":")[1];
      if (!portHex || Number.parseInt(portHex, 16) !== port) continue;
      if (inode && inode !== "0") inodes.add(inode);
    }
  }
  if (!inodes.size) return [];

  const pids = new Set<number>();
  let entries: string[] = [];
  try {
    entries = readdirSync("/proc");
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const fdDir = `/proc/${entry}/fd`;
    let fds: string[] = [];
    try {
      fds = readdirSync(fdDir);
    } catch {
      continue;
    }
    for (const fd of fds) {
      let target = "";
      try {
        target = readlinkSync(`${fdDir}/${fd}`);
      } catch {
        continue;
      }
      const match = /^socket:\[(\d+)\]$/.exec(target);
      if (match && inodes.has(match[1] ?? "")) {
        pids.add(Number(entry));
        break;
      }
    }
  }
  return [...pids];
}

/** True when something accepts TCP connections on the port. */
export function isPortOpen(port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new Socket();
    const done = (value: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
    socket.connect(port, "127.0.0.1");
  });
}

export interface SleepInhibitor {
  stop: () => void;
}

/**
 * Keep the machine awake while the daemon runs. Linux uses systemd-inhibit, macOS caffeinate.
 * Windows has no per-process CLI equivalent, so it is reported as unsupported instead of
 * silently changing system power settings.
 */
export function startSleepInhibitor(log: (message: string) => void): SleepInhibitor | null {
  if (process.platform === "linux") {
    const child: ChildProcess = spawn(
      "systemd-inhibit",
      [
        "--what=sleep:idle",
        "--who=Mistgram",
        "--why=Mistgram keeps the agent available",
        "--mode=block",
        "sleep",
        "infinity",
      ],
      { stdio: "ignore" },
    );
    let failed = false;
    child.on("error", () => {
      failed = true;
      log("sleep inhibition unavailable (systemd-inhibit not found); restarts still happen after resume");
    });
    child.on("exit", (code) => {
      if (!failed && code) log(`sleep inhibitor exited with code ${code}`);
    });
    return { stop: () => child.kill("SIGTERM") };
  }

  if (process.platform === "darwin") {
    const child: ChildProcess = spawn("caffeinate", ["-i", "-m", "-s", "-w", String(process.pid)], {
      stdio: "ignore",
    });
    child.on("error", () => log("sleep inhibition unavailable (caffeinate not found)"));
    return { stop: () => child.kill("SIGTERM") };
  }

  log("sleep inhibition is not supported on Windows; the supervisor still restarts after resume");
  return null;
}

export function commandExists(command: string): boolean {
  const probe = process.platform === "win32" ? "where" : "which";
  return runQuiet(probe, [command]).trim().length > 0;
}

const SYSTEMD_STATES = new Set(["running", "degraded", "starting", "initializing", "maintenance"]);

export function systemdUserAvailable(): boolean {
  if (process.platform !== "linux") return false;
  const result = spawnSync("systemctl", ["--user", "is-system-running"], {
    encoding: "utf8",
    timeout: 5000,
    windowsHide: true,
  });
  if (result.error) return false;
  // `offline`/`unknown` mean systemctl exists but no user manager is running (containers, WSL).
  return SYSTEMD_STATES.has(String(result.stdout ?? "").trim());
}
