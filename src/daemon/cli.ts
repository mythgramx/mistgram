/** Command line for the daemon: lifecycle, diagnostics and boot integration. */

import { closeSync, openSync, rmSync, statfsSync } from "node:fs";
import { spawn } from "node:child_process";
import { daemonEntry, nodeArgs, nodeVersion, resolveTsxLoader } from "./command.ts";
import { followFile, tailFile } from "./logs.ts";
import { daemonPaths, ensureDaemonDirs, resolveRoot } from "./paths.ts";
import { isAlive, isPortOpen, listenerPids, systemdUserAvailable, terminate } from "./proc.ts";
import {
  detectServiceManager,
  installService,
  launchdPlist,
  launchdPlistPath,
  serviceState,
  systemdUnit,
  systemdUnitPath,
  uninstallService,
  windowsWrapper,
  type ServiceContext,
} from "./service.ts";
import { clearLock, readHeartbeat, readLock, readStatus } from "./state.ts";
import { Supervisor } from "./supervisor.ts";
import type { DaemonStatus } from "./types.ts";

type Flags = Record<string, string | boolean>;

function parseFlags(argv: string[]): Flags {
  const flags: Flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token?.startsWith("-")) continue;
    const name = token.replace(/^--?/, "");
    if (name.includes("=")) {
      const [key, ...rest] = name.split("=");
      flags[key] = rest.join("=");
      continue;
    }
    if (name.startsWith("no-")) {
      flags[name.slice(3)] = false;
      continue;
    }
    const next = argv[index + 1];
    if (next && !next.startsWith("-")) {
      flags[name] = next;
      index += 1;
    } else {
      flags[name] = true;
    }
  }
  return flags;
}

function context(flags: Flags) {
  const root = resolveRoot(typeof flags.root === "string" ? flags.root : null);
  const paths = daemonPaths(root);
  const explicit = typeof flags.port === "string" ? flags.port : process.env.PORT;
  let port = explicit ? Number(explicit) : Number.NaN;
  if (!Number.isFinite(port) || port <= 0) {
    // Follow the port the daemon was started with, so no command needs a flag twice.
    const status = readStatus(paths);
    port = status?.port && status.port > 0 ? status.port : 1000;
  }
  return { root, port, paths };
}

function url(port: number): string {
  return process.env.MISTGRAM_PUBLIC_URL?.replace(/\/$/, "") || `http://localhost:${port}`;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function ago(at: number): string {
  if (!at) return "never";
  return `${formatDuration(Math.max(0, Date.now() - at))} ago`;
}

async function probe(port: number, timeoutMs = 1500): Promise<{ ok: boolean; latencyMs: number; detail: string }> {
  const started = Date.now();
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    if (!response.ok) return { ok: false, latencyMs: Date.now() - started, detail: `HTTP ${response.status}` };
    return { ok: true, latencyMs: Date.now() - started, detail: text.slice(0, 160) };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - started, detail: (err as Error).message };
  }
}

/** Wait until *our* supervisor owns the lock and the port answers, not just any server on the port. */
async function waitForSupervisor(
  paths: ReturnType<typeof daemonPaths>,
  port: number,
  timeoutMs: number,
): Promise<DaemonStatus | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const lock = readLock(paths);
    const status = readStatus(paths);
    if (
      lock &&
      isAlive(lock.pid) &&
      status?.pid === lock.pid &&
      (status.state === "running" || status.state === "starting")
    ) {
      const live = await probe(port, 1200);
      if (live.ok) return status;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return null;
}

async function waitForHealth(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await probe(port, 1200);
    if (result.ok) return true;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return false;
}

function printStatus(status: DaemonStatus, live: { ok: boolean; latencyMs: number } | null): void {
  const uptime = formatDuration(Date.now() - status.startedAt);
  const rows: Array<[string, string]> = [
    ["state", status.state],
    ["url", url(status.port)],
    ["supervisor", `pid ${status.pid} · up ${uptime}`],
    ["server", status.childPid ? `pid ${status.childPid}` : "not running"],
    ["health", live ? (live.ok ? `ok (${live.latencyMs}ms)` : `failing: ${status.health.lastError ?? "no response"}`) : "unknown"],
    ["restarts", String(status.restarts)],
    ["last exit", status.lastExit ? `${status.lastExit.code ?? status.lastExit.signal} · ${ago(status.lastExit.at)}` : "never"],
    ["sleep", status.inhibitSleep ? "inhibited while running" : "not inhibited"],
    ["logs", status.logs.server],
  ];
  const width = Math.max(...rows.map(([label]) => label.length));
  for (const [label, value] of rows) console.log(`  ${label.padEnd(width)}  ${value}`);
}

// ---- commands -------------------------------------------------------------

async function commandStart(flags: Flags): Promise<void> {
  const { root, port, paths } = context(flags);
  ensureDaemonDirs(paths);
  const lock = readLock(paths);
  if (lock && isAlive(lock.pid)) {
    const live = await probe(port);
    console.log(`Mistgram daemon is already running (pid ${lock.pid}) on port ${port}.`);
    console.log(`  ${url(port)}`);
    if (!live.ok) console.log(`  health: ${live.detail}`);
    return;
  }

  const args = nodeArgs(root, daemonEntry(root), ["run", "--root", root, "--port", String(port)]);
  if (flags["inhibit-sleep"] === true) args.push("--inhibit-sleep");
  rmSync(paths.statusFile, { force: true });
  const fd = openSync(paths.bootLog, "a");
  const child = spawn(process.execPath, args, {
    cwd: root,
    detached: true,
    stdio: ["ignore", fd, fd],
    env: { ...process.env, MISTGRAM_ROOT: root, PORT: String(port) },
    windowsHide: true,
  });
  closeSync(fd);
  child.unref();

  const status = await waitForSupervisor(paths, port, Number(flags.timeout ?? 60_000));
  if (status) {
    console.log(`Mistgram daemon started (supervisor pid ${status.pid}, server pid ${status.childPid}).`);
    console.log(`  ${url(port)}`);
    console.log(`  logs  ${paths.serverLog}`);
    console.log("It restarts the server on crash or hang and keeps running after this terminal closes.");
    return;
  }
  console.error("The daemon did not become healthy in time.");
  const busy = await isPortOpen(port);
  if (busy && !listenerPids(port).length) {
    console.error(`Port ${port} is answering but its process could not be identified; free it and retry.`);
  }
  console.error("\nSupervisor output:\n");
  console.error(tailFile(paths.supervisorLog, 40) || "(empty)");
  console.error("\nServer output:\n");
  console.error(tailFile(paths.serverLog, 40) || "(empty)");
  process.exitCode = 1;
}

async function commandStop(flags: Flags): Promise<void> {
  const { port, paths } = context(flags);
  const status = readStatus(paths);
  const lock = readLock(paths);
  const pid = status?.pid ?? lock?.pid ?? null;
  let stopped = false;

  if (pid && isAlive(pid)) {
    console.log(`Stopping supervisor pid ${pid}…`);
    await terminate(pid, Number(flags.timeout ?? 20_000));
    stopped = true;
  }
  const childPid = status?.childPid ?? null;
  if (childPid && isAlive(childPid)) {
    await terminate(childPid, 10_000);
    stopped = true;
  }
  if (flags.force === true) {
    for (const listener of listenerPids(port)) {
      if (listener === process.pid) continue;
      console.log(`Killing process ${listener} holding port ${port}…`);
      await terminate(listener, 5_000);
      stopped = true;
    }
  }
  clearLock(paths);
  console.log(stopped ? "Mistgram daemon stopped." : "Mistgram daemon is not running.");
}

async function commandRestart(flags: Flags): Promise<void> {
  await commandStop(flags);
  await new Promise((resolve) => setTimeout(resolve, 400));
  await commandStart(flags);
}

async function commandStatus(flags: Flags): Promise<void> {
  const { port, paths } = context(flags);
  const status = readStatus(paths);
  const live = await probe(port);
  const lock = readLock(paths);
  const heartbeat = readHeartbeat(paths);
  const manager = detectServiceManager();
  const service = serviceState(manager);

  if (flags.json === true) {
    console.log(JSON.stringify({ status, live, lock, heartbeat, service: { manager, ...service } }, null, 2));
    return;
  }

  console.log("Mistgram daemon\n");
  if (!status) {
    console.log("  state             not running (no status file yet)");
    console.log(`  port ${port}        ${live.ok ? "answered by another process" : "free"}`);
    console.log(`  boot service      ${service.installed ? service.detail : "not installed"}`);
    return;
  }
  printStatus(status, live);
  console.log(`  boot service      ${service.installed ? `${manager} · ${service.detail}` : "not installed (daemon start only)"}`);
  if (!live.ok && status.state === "running") {
    console.log("\n  The supervisor reports running but the port does not answer; it will restart the server.");
  }
  if (heartbeat) console.log(`  heartbeat         ${ago(heartbeat.at)}`);
}

async function commandLogs(flags: Flags): Promise<void> {
  const { paths } = context(flags);
  const which = typeof flags.file === "string" ? flags.file : flags.supervisor === true ? "supervisor" : "server";
  const file = which === "supervisor" ? paths.supervisorLog : which === "boot" ? paths.bootLog : paths.serverLog;
  const lines = Number(typeof flags.lines === "string" ? flags.lines : 80);
  const text = tailFile(file, lines);
  console.log(text || `(${file} is empty)`);
  if (flags.follow === true || flags.f === true) {
    console.log(`\n— following ${file} (Ctrl+C to stop) —`);
    const stop = followFile(file, (chunk) => process.stdout.write(chunk));
    await new Promise<void>((resolve) => {
      process.once("SIGINT", () => {
        stop();
        resolve();
      });
    });
  }
}

async function commandRun(flags: Flags): Promise<void> {
  const { root, port } = context(flags);
  const supervisor = new Supervisor({
    root,
    port,
    inhibitSleep: flags["inhibit-sleep"] === true,
    onLog: (message) => {
      if (process.stdout.isTTY) process.stdout.write(`${new Date().toISOString()} ${message}\n`);
    },
  });

  // A closed terminal must not take the daemon down.
  process.on("SIGHUP", () => supervisor.log("SIGHUP ignored (terminal closed)"));
  const shutdown = (signal: string) => {
    void supervisor.stop(signal).then(() => process.exit(0));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  // Keep supervising even if something inside the supervisor throws.
  process.on("uncaughtException", (err) => supervisor.log(`uncaught exception: ${err.stack ?? err.message}`));
  process.on("unhandledRejection", (reason) => supervisor.log(`unhandled rejection: ${String(reason)}`));
  process.stdout.on("error", () => {});
  process.stderr.on("error", () => {});

  await supervisor.start();
  console.log(`Mistgram supervisor running (pid ${process.pid}) on port ${port}`);
  // Stay alive; the tick interval and the child keep the loop busy.
  await new Promise<void>(() => {});
}

function serviceContext(root: string, port: number, paths: ReturnType<typeof daemonPaths>, inhibitSleep: boolean): ServiceContext {
  return {
    root,
    port,
    node: process.execPath,
    loader: resolveTsxLoader(root),
    daemonEntry: daemonEntry(root),
    logs: { supervisor: paths.supervisorLog },
    inhibitSleep,
  };
}

async function commandInstall(flags: Flags): Promise<void> {
  const { root, port, paths } = context(flags);
  ensureDaemonDirs(paths);
  const inhibitSleep = flags["inhibit-sleep"] !== false;
  const ctx = serviceContext(root, port, paths, inhibitSleep);
  const manager = detectServiceManager();

  if (flags.print === true) {
    if (manager === "launchd") console.log(launchdPlist(ctx));
    else if (manager === "schtasks") console.log(windowsWrapper(ctx));
    else console.log(systemdUnit(ctx));
    return;
  }

  if (manager === "none") {
    console.error(
      "No supported service manager was found (systemd user manager, launchd or Windows Task Scheduler).",
    );
    console.error("`daemon start` still survives a closed terminal; for boot persistence run");
    console.error("`daemon start` from a login hook, or install a service manager and retry.");
    process.exitCode = 1;
    return;
  }

  // A manually started supervisor would fight the service for the port.
  const lock = readLock(paths);
  if (lock && isAlive(lock.pid)) {
    console.log(`Stopping the manually started supervisor (pid ${lock.pid}) so the service can own the port…`);
    await terminate(lock.pid, 20_000);
    clearLock(paths);
  }

  const result = installService(ctx, manager);
  if (!result.ok) {
    console.error(`Could not install the boot service: ${result.detail}`);
    console.error("\n`daemon start` still works and survives a closed terminal. For boot persistence, run");
    console.error("`daemon start` from your login shell profile, or install a service manager.");
    process.exitCode = 1;
    return;
  }
  console.log(`Boot service installed (${result.manager}).`);
  console.log(`  ${result.detail}`);
  if (result.manager === "systemd") console.log(`  unit   ${systemdUnitPath()}`);
  if (result.manager === "launchd") console.log(`  plist  ${launchdPlistPath()}`);
  console.log(`  sleep  ${inhibitSleep ? "inhibited while the daemon runs" : "not inhibited"}`);
  console.log(`\nThe daemon now starts on boot and is restarted by the OS if it ever dies.`);
  console.log(`  ${url(port)}`);
  const healthy = await waitForHealth(port, 45_000);
  console.log(healthy ? "Health check: ok" : "Health check: not answering yet — see `daemon logs --supervisor`");
}

async function commandUninstall(flags: Flags): Promise<void> {
  const manager = detectServiceManager();
  const result = uninstallService(manager);
  console.log(result.ok ? `Boot service removed (${result.manager}): ${result.detail}` : result.detail);
  if (flags.keep === true) return;
  await commandStop(flags);
}

async function commandDoctor(flags: Flags): Promise<void> {
  const { root, port, paths } = context(flags);
  const node = nodeVersion();
  const lock = readLock(paths);
  const status = readStatus(paths);
  const live = await probe(port);
  const listeners = listenerPids(port).filter((pid) => pid !== process.pid);
  const manager = detectServiceManager();
  const service = serviceState(manager);
  let free = "unknown";
  try {
    const stats = statfsSync(root);
    free = `${Math.round((stats.bavail * stats.bsize) / 1024 ** 3)}GB free`;
  } catch {
    free = "unavailable";
  }

  const checks: Array<[boolean, string, string]> = [
    [node.ok, "Node.js", `${node.version}${node.ok ? "" : " — needs >= 22.5 for node:sqlite"}`],
    [true, "Root", root],
    [true, "Disk", free],
    [!listeners.length || Boolean(lock && isAlive(lock.pid)), "Port", listeners.length ? `${port} held by pid ${listeners.join(", ")}` : `${port} free`],
    [Boolean(lock && isAlive(lock.pid)), "Supervisor", lock ? `pid ${lock.pid}${isAlive(lock.pid) ? "" : " (stale lock)"}` : "not running"],
    [live.ok, "HTTP health", live.ok ? `ok (${live.latencyMs}ms)` : live.detail],
    [status?.state === "running", "Reported state", status?.state ?? "no status file"],
    [service.installed, "Boot service", service.installed ? `${manager} · ${service.detail}` : "not installed"],
    [true, "Logs", paths.serverLog],
    [true, "Sleep inhibition", process.platform === "win32" ? "unsupported on Windows" : "available"],
    [true, "systemd user", process.platform === "linux" ? (systemdUserAvailable() ? "available" : "not available") : "n/a"],
  ];

  console.log("Mistgram daemon doctor\n");
  for (const [ok, label, detail] of checks) {
    console.log(`  ${ok ? "OK  " : "WARN"}  ${label.padEnd(16)} ${detail}`);
  }
  const warnings = checks.filter(([ok]) => !ok).length;
  console.log(`\n${warnings === 0 ? "Everything checks out." : `${warnings} item(s) need attention.`}`);
}

function usage(): void {
  console.log(`Mistgram daemon

  daemon start        start the supervisor detached (survives the terminal closing)
  daemon stop         stop the supervisor and its server
  daemon restart      stop then start
  daemon status       state, pids, health, restarts, boot service (--json for machines)
  daemon logs         server log (--supervisor, --boot, --lines N, --follow)
  daemon run          run the supervisor in the foreground (used by systemd/launchd/task)
  daemon install      register the boot service (systemd user, launchd, Windows task)
  daemon uninstall    remove the boot service and stop the daemon
  daemon doctor       check node, port, health, lock, service and disk

Flags: --root <path>  --port <n>  --inhibit-sleep  --no-inhibit-sleep  --print  --force`);
}

export async function main(argv: string[]): Promise<void> {
  const [command = "status", ...rest] = argv;
  const flags = parseFlags(rest);
  switch (command) {
    case "start":
      return commandStart(flags);
    case "stop":
      return commandStop(flags);
    case "restart":
      return commandRestart(flags);
    case "status":
      return commandStatus(flags);
    case "logs":
      return commandLogs(flags);
    case "run":
      return commandRun(flags);
    case "install":
      return commandInstall(flags);
    case "uninstall":
      return commandUninstall(flags);
    case "doctor":
      return commandDoctor(flags);
    case "help":
    case "--help":
    case "-h":
      usage();
      return;
    default:
      usage();
      process.exitCode = 1;
  }
}

