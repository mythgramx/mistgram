/**
 * The supervisor: one long-lived process that owns the server, watches its health and brings it back
 * after any failure. It never gives up — the backoff is capped, the crash-loop breaker only slows the
 * restarts down, and every failure is logged with the reason.
 */

import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { sleep } from "../util/async.ts";
import { serverCommand } from "./command.ts";
import { RotatingLog } from "./logs.ts";
import { daemonPaths, ensureDaemonDirs, type DaemonPaths } from "./paths.ts";
import { isAlive, listenerPids, startSleepInhibitor, type SleepInhibitor } from "./proc.ts";
import { acquireLock, releaseLock, writeHeartbeat, writeStatus } from "./state.ts";
import type { DaemonState, DaemonStatus, HealthSnapshot, SupervisorOptions } from "./types.ts";

const HEALTHY_RESET_MS = 60_000;

export class Supervisor {
  private readonly paths: DaemonPaths;
  private readonly owner = randomUUID();
  private readonly port: number;
  private readonly root: string;
  private readonly command: string;
  private readonly args: string[];
  private readonly env: Record<string, string>;
  private readonly healthPath: string;
  private readonly healthIntervalMs: number;
  private readonly healthTimeoutMs: number;
  private readonly maxHealthFailures: number;
  private readonly restartBaseMs: number;
  private readonly restartMaxMs: number;
  private readonly restartWindowMs: number;
  private readonly maxRestartsPerWindow: number;
  private readonly stopGraceMs: number;
  private readonly tickMs: number;
  private readonly inhibitSleep: boolean;
  private readonly reclaimPort: boolean;
  private readonly resumeThresholdMs: number;
  private readonly onLog?: (line: string) => void;

  private readonly serverLog: RotatingLog;
  private readonly supervisorLog: RotatingLog;

  private child: ChildProcess | null = null;
  private childStartedAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private inhibitor: SleepInhibitor | null = null;

  private state: DaemonState = "starting";
  private startedAt = Date.now();
  private restarts = 0;
  private restartTimes: number[] = [];
  private nextRestartAt: number | null = null;
  private lastExit: DaemonStatus["lastExit"] = null;
  private health: HealthSnapshot = { ok: false, checkedAt: 0, latencyMs: 0, failures: 0, lastError: null };
  private healthFailures = 0;
  private probing = false;
  private nextHealthAt = 0;
  private lastTick = Date.now();
  private lastStatusAt = 0;
  private lastHeartbeatAt = 0;
  private stopping = false;
  private stopPromise: Promise<void> | null = null;

  constructor(options: SupervisorOptions) {
    this.paths = daemonPaths(options.root);
    this.root = this.paths.root;
    this.port = options.port;
    const fallback = serverCommand(this.root);
    this.command = options.command ?? fallback.command;
    this.args = options.args ?? fallback.args;
    this.env = options.env ?? {};
    this.healthPath = options.healthPath ?? "/api/health";
    this.healthIntervalMs = options.healthIntervalMs ?? 5_000;
    this.healthTimeoutMs = options.healthTimeoutMs ?? 4_000;
    this.maxHealthFailures = options.maxHealthFailures ?? 3;
    this.restartBaseMs = options.restartBaseMs ?? 1_000;
    this.restartMaxMs = options.restartMaxMs ?? 30_000;
    this.restartWindowMs = options.restartWindowMs ?? 5 * 60_000;
    this.maxRestartsPerWindow = options.maxRestartsPerWindow ?? 10;
    this.stopGraceMs = options.stopGraceMs ?? 10_000;
    this.tickMs = options.tickMs ?? 250;
    this.inhibitSleep = options.inhibitSleep ?? false;
    this.reclaimPort = options.reclaimPort ?? true;
    this.resumeThresholdMs = options.resumeThresholdMs ?? 30_000;
    this.onLog = options.onLog;
    this.serverLog = new RotatingLog(this.paths.serverLog, options.logMaxBytes, options.logKeep);
    this.supervisorLog = new RotatingLog(this.paths.supervisorLog, options.logMaxBytes, options.logKeep);
  }

  get statusFile(): string {
    return this.paths.statusFile;
  }

  async start(): Promise<void> {
    ensureDaemonDirs(this.paths);
    const lock = acquireLock(this.paths, this.owner);
    if (!lock.ok) {
      throw new Error(
        `Another Mistgram daemon is already running (pid ${lock.pid}). Use \`daemon status\` or \`daemon stop\` first.`,
      );
    }
    this.startedAt = Date.now();
    this.log(`supervisor started (pid ${process.pid}) on port ${this.port}`);
    this.log(`root ${this.root}`);
    this.log(`server command ${this.command} ${this.args.join(" ")}`);

    if (this.reclaimPort) await this.reclaim();
    if (this.inhibitSleep) {
      this.inhibitor = startSleepInhibitor((message) => this.log(message));
      if (this.inhibitor) this.log("sleep inhibition enabled");
    }

    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.spawnChild();
    this.writeStatusNow();
  }

  async stop(reason = "stopped"): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = this.stopInternal(reason);
    return this.stopPromise;
  }

  private async stopInternal(reason: string): Promise<void> {
    this.stopping = true;
    this.state = "stopping";
    this.writeStatusNow();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.inhibitor?.stop();
    this.inhibitor = null;
    await this.killChild(reason);
    this.state = "stopped";
    this.nextRestartAt = null;
    this.writeStatusNow();
    releaseLock(this.paths, this.owner);
    this.log(`supervisor stopped (${reason})`);
  }

  status(): DaemonStatus {
    return {
      pid: process.pid,
      root: this.root,
      port: this.port,
      url: `http://127.0.0.1:${this.port}`,
      state: this.state,
      startedAt: this.startedAt,
      updatedAt: Date.now(),
      childPid: this.child?.pid ?? null,
      childStartedAt: this.childStartedAt || null,
      restarts: this.restarts,
      lastExit: this.lastExit,
      nextRestartAt: this.nextRestartAt,
      health: this.health,
      inhibitSleep: Boolean(this.inhibitor),
      logs: {
        server: this.paths.serverLog,
        supervisor: this.paths.supervisorLog,
        boot: this.paths.bootLog,
      },
      node: process.version,
      platform: process.platform,
    };
  }

  log(message: string): void {
    const line = `${new Date().toISOString()} ${message}\n`;
    this.supervisorLog.write(line);
    this.onLog?.(message);
  }

  // ---- internals ----------------------------------------------------------

  private tick(): void {
    const now = Date.now();
    if (now - this.lastTick > this.resumeThresholdMs) {
      const seconds = Math.round((now - this.lastTick) / 1000);
      this.log(`clock jumped ${seconds}s — the machine likely slept; re-checking the server`);
      this.healthFailures = 0;
      this.nextHealthAt = 0;
    }
    this.lastTick = now;

    if (!this.stopping && !this.child && this.nextRestartAt !== null && now >= this.nextRestartAt) {
      this.spawnChild();
    }

    if (this.child && !this.stopping && !this.probing && now >= this.nextHealthAt) {
      this.nextHealthAt = now + this.healthIntervalMs;
      void this.probeHealth();
    }

    if (now - this.lastStatusAt >= 1_000) this.writeStatusNow();
    if (now - this.lastHeartbeatAt >= 1_000) {
      this.lastHeartbeatAt = now;
      writeHeartbeat(this.paths, this.status());
    }
  }

  private spawnChild(): void {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...this.env,
      PORT: String(this.port),
      MISTGRAM_ROOT: this.root,
      MISTGRAM_DAEMON: "1",
    };
    this.state = "starting";
    this.nextRestartAt = null;
    let child: ChildProcess;
    try {
      child = spawn(this.command, this.args, {
        cwd: this.root,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      this.log(`could not spawn the server: ${(err as Error).message}`);
      this.scheduleRestart();
      return;
    }
    this.child = child;
    this.childStartedAt = Date.now();
    this.healthFailures = 0;
    this.nextHealthAt = Date.now() + Math.min(1_000, this.healthIntervalMs);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => this.serverLog.write(chunk));
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => this.serverLog.write(chunk));
    child.on("error", (err) => this.log(`server process error: ${err.message}`));
    // `exit` fires even when a grandchild keeps the stdio pipes open; `close` would not.
    child.on("exit", (code, signal) => this.onChildExit(code, signal));
    this.log(`server started (pid ${child.pid ?? "?"})`);
    this.writeStatusNow();
  }

  private onChildExit(code: number | null, signal: NodeJS.Signals | null): void {
    const pid = this.child?.pid ?? null;
    this.child = null;
    this.lastExit = { code, signal, at: Date.now() };
    if (this.stopping) {
      this.log(`server stopped (pid ${pid})`);
      return;
    }
    this.scheduleRestart(code, signal);
  }

  private scheduleRestart(code?: number | null, signal?: string | null): void {
    const now = Date.now();
    this.restarts += 1;
    this.restartTimes.push(now);
    this.restartTimes = this.restartTimes.filter((at) => now - at <= this.restartWindowMs);
    const delay = this.backoffMs();
    this.nextRestartAt = now + delay;
    this.state = this.restartTimes.length > this.maxRestartsPerWindow ? "degraded" : "restarting";
    const why = code === undefined ? "spawn failure" : `exit ${code ?? "null"}${signal ? ` signal ${signal}` : ""}`;
    this.log(`server ${why}; restart #${this.restarts} in ${delay}ms (${this.state})`);
    this.writeStatusNow();
  }

  private backoffMs(): number {
    const step = Math.max(0, this.restartTimes.length - 1);
    return Math.min(this.restartMaxMs, this.restartBaseMs * 2 ** Math.min(step, 10));
  }

  private async probeHealth(): Promise<void> {
    if (this.probing) return;
    this.probing = true;
    const started = Date.now();
    try {
      const response = await fetch(`http://127.0.0.1:${this.port}${this.healthPath}`, {
        signal: AbortSignal.timeout(this.healthTimeoutMs),
        headers: { "user-agent": "mistgram-daemon" },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      await response.arrayBuffer().catch(() => Buffer.alloc(0));
      const latencyMs = Date.now() - started;
      this.healthFailures = 0;
      this.health = { ok: true, checkedAt: Date.now(), latencyMs, failures: 0, lastError: null };
      if (this.state !== "running" && !this.stopping) {
        this.state = "running";
        this.log(`server healthy (${latencyMs}ms)`);
      }
      if (this.childStartedAt && Date.now() - this.childStartedAt > HEALTHY_RESET_MS) {
        this.restartTimes = [];
      }
    } catch (err) {
      this.healthFailures += 1;
      this.health = {
        ok: false,
        checkedAt: Date.now(),
        latencyMs: Date.now() - started,
        failures: this.healthFailures,
        lastError: (err as Error).message,
      };
      if (!this.stopping && this.healthFailures >= this.maxHealthFailures) {
        this.state = "unhealthy";
        this.log(
          `health check failed ${this.healthFailures} times (${this.health.lastError}); restarting the server`,
        );
        await this.killChild("unhealthy");
      }
    } finally {
      this.probing = false;
    }
  }

  private async killChild(reason: string): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    this.log(`stopping server pid ${child.pid ?? "?"} (${reason})`);
    try {
      child.kill("SIGTERM");
    } catch {
      // Already gone.
    }
    const deadline = Date.now() + this.stopGraceMs;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) return;
      await sleep(100);
    }
    if (child.exitCode === null && child.signalCode === null) {
      this.log(`server did not exit within ${this.stopGraceMs}ms; sending SIGKILL`);
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignored.
      }
    }
  }

  /** Free the port from an orphaned server left by a previous supervisor or a manual start. */
  private async reclaim(): Promise<void> {
    const pids = listenerPids(this.port).filter((pid) => pid !== process.pid && isAlive(pid));
    if (!pids.length) return;
    for (const pid of pids) {
      this.log(`port ${this.port} is held by pid ${pid}; asking it to stop`);
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // Ignored.
      }
    }
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const left = listenerPids(this.port).filter((pid) => pid !== process.pid && isAlive(pid));
      if (!left.length) return;
      await sleep(150);
    }
    for (const pid of listenerPids(this.port)) {
      if (pid === process.pid) continue;
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Ignored.
      }
    }
  }

  private writeStatusNow(): void {
    this.lastStatusAt = Date.now();
    writeStatus(this.paths, this.status());
  }
}
