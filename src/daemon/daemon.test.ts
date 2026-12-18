/**
 * Daemon tests run real child processes on the real filesystem: a fake server script is spawned,
 * killed, hung and crash-looped, and the supervisor has to bring it back every time.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RotatingLog, tailFile } from "./logs.ts";
import { daemonPaths } from "./paths.ts";
import { isAlive } from "./proc.ts";
import { acquireLock, readHeartbeat, readLock, readStatus, releaseLock } from "./state.ts";
import { launchdPlist, systemdUnit, windowsWrapper } from "./service.ts";
import { Supervisor } from "./supervisor.ts";

const FAKE_SERVER = `
import { createServer } from "node:http";
const mode = process.env.FAKE_MODE || "ok";
const port = Number(process.env.PORT);
if (mode === "crash") {
  console.error("fake server crashing on purpose");
  process.exit(9);
}
const server = createServer((req, res) => {
  if (mode === "hang") return;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true, app: "mistgram" }));
});
server.listen(port, "127.0.0.1", () => console.log("fake server listening on " + port));
`;

function workspace(): { root: string; script: string; port: number } {
  const root = mkdtempSync(join(tmpdir(), "mistgram-daemon-"));
  const script = join(root, "fake-server.mjs");
  writeFileSync(script, FAKE_SERVER);
  return { root, script, port: 0 };
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor<T>(check: () => T | Promise<T>, timeoutMs = 6000, intervalMs = 25): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return null;
}

function makeSupervisor(
  root: string,
  script: string,
  port: number,
  overrides: Partial<ConstructorParameters<typeof Supervisor>[0]> = {},
): Supervisor {
  return new Supervisor({
    root,
    port,
    command: process.execPath,
    args: [script],
    tickMs: 40,
    healthIntervalMs: 80,
    healthTimeoutMs: 400,
    maxHealthFailures: 12,
    restartBaseMs: 60,
    restartMaxMs: 400,
    stopGraceMs: 800,
    reclaimPort: false,
    ...overrides,
  });
}

async function healthy(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(500) });
    return response.ok;
  } catch {
    return false;
  }
}

test("the supervisor starts the server, reports healthy and stops it cleanly", async () => {
  const { root, script } = workspace();
  const port = await freePort();
  const paths = daemonPaths(root);
  const supervisor = makeSupervisor(root, script, port);
  try {
    await supervisor.start();
    assert.ok(await waitFor(() => healthy(port)), "the server should answer /api/health");

    const running = await waitFor(() => {
      const status = readStatus(paths);
      return status?.state === "running" ? status : null;
    });
    assert.ok(running, "status should report running");
    assert.equal(running.pid, process.pid);
    assert.ok(running.childPid && isAlive(running.childPid));
    assert.equal(running.restarts, 0);
    assert.ok(readLock(paths)?.pid === process.pid);

    const heartbeat = await waitFor(() => {
      const value = readHeartbeat(paths);
      return value?.state === "running" ? value : null;
    });
    assert.ok(heartbeat, "the heartbeat file should report a running daemon");

    await supervisor.stop("test");
    assert.equal(readStatus(paths)?.state, "stopped");
    assert.equal(isAlive(running.childPid), false);
    assert.equal(readLock(paths), null);
    assert.equal(await healthy(port), false);
  } finally {
    await supervisor.stop("cleanup");
    rmSync(root, { recursive: true, force: true });
  }
});

test("a killed server is restarted automatically", async () => {
  const { root, script } = workspace();
  const port = await freePort();
  const paths = daemonPaths(root);
  const supervisor = makeSupervisor(root, script, port);
  try {
    await supervisor.start();
    assert.ok(await waitFor(() => healthy(port)));
    const first = await waitFor(() => readStatus(paths)?.childPid ?? null);
    assert.ok(first);

    process.kill(first, "SIGKILL");
    const recovered = await waitFor(() => {
      const status = readStatus(paths);
      if (!status || !status.childPid || status.childPid === first) return null;
      return status.state === "running" && status.restarts >= 1 ? status : null;
    });
    assert.ok(recovered, "a new server process should be running");
    assert.ok(isAlive(recovered.childPid));
    assert.ok(await waitFor(() => healthy(port)));
    assert.match(readFileSync(paths.supervisorLog, "utf8"), /restart #1/);
  } finally {
    await supervisor.stop("cleanup");
    rmSync(root, { recursive: true, force: true });
  }
});

test("a crash loop backs off and is flagged as degraded without giving up", async () => {
  const { root, script } = workspace();
  const port = await freePort();
  const paths = daemonPaths(root);
  const supervisor = makeSupervisor(root, script, port, {
    env: { FAKE_MODE: "crash" },
    restartBaseMs: 40,
    restartMaxMs: 200,
    maxRestartsPerWindow: 2,
    restartWindowMs: 10_000,
  });
  try {
    await supervisor.start();
    const degraded = await waitFor(() => {
      const status = readStatus(paths);
      return status?.state === "degraded" ? status : null;
    });
    assert.ok(degraded, "the crash-loop breaker should flag degraded");
    assert.ok(degraded.restarts >= 3, `expected several restarts, got ${degraded.restarts}`);
    assert.ok(degraded.nextRestartAt, "a restart should still be scheduled");
    const delay = degraded.nextRestartAt - Date.now();
    assert.ok(delay <= 200, `backoff should be capped, got ${delay}ms`);
    assert.match(readFileSync(paths.supervisorLog, "utf8"), /exit 9/);

    // Still retrying: the count keeps climbing after the breaker tripped.
    const before = degraded.restarts;
    const climbed = await waitFor(() => {
      const status = readStatus(paths);
      return status && status.restarts > before ? status : null;
    }, 3000);
    assert.ok(climbed, "the supervisor must keep restarting");
  } finally {
    await supervisor.stop("cleanup");
    rmSync(root, { recursive: true, force: true });
  }
});

test("a hung server is killed by the health watchdog and replaced", async () => {
  const { root, script } = workspace();
  const port = await freePort();
  const paths = daemonPaths(root);
  const supervisor = makeSupervisor(root, script, port, {
    env: { FAKE_MODE: "hang" },
    healthIntervalMs: 60,
    healthTimeoutMs: 150,
    maxHealthFailures: 2,
  });
  try {
    await supervisor.start();
    const first = await waitFor(() => readStatus(paths)?.childPid ?? null);
    assert.ok(first);
    const replaced = await waitFor(() => {
      const status = readStatus(paths);
      if (!status || !status.childPid || status.childPid === first) return null;
      return status.restarts >= 1 ? status : null;
    }, 8000);
    assert.ok(replaced, "the hung server should have been killed and restarted");
    assert.equal(isAlive(first), false);
    assert.match(readFileSync(paths.supervisorLog, "utf8"), /health check failed/);
  } finally {
    await supervisor.stop("cleanup");
    rmSync(root, { recursive: true, force: true });
  }
});

test("a second supervisor cannot start on the same root", async () => {
  const { root, script } = workspace();
  const port = await freePort();
  const first = makeSupervisor(root, script, port);
  const second = makeSupervisor(root, script, port);
  try {
    await first.start();
    await assert.rejects(() => second.start(), /already running/i);
  } finally {
    await second.stop("cleanup");
    await first.stop("cleanup");
    rmSync(root, { recursive: true, force: true });
  }
});

test("a stale lock from a dead process does not block a start", async () => {
  const root = mkdtempSync(join(tmpdir(), "mistgram-daemon-"));
  const paths = daemonPaths(root);
  try {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(paths.dir, { recursive: true });
    writeFileSync(paths.lockFile, JSON.stringify({ pid: 2_147_000_000, startedAt: 1, root }));
    const lock = acquireLock(paths);
    assert.deepEqual(lock, { ok: true });
    releaseLock(paths);
    assert.equal(readLock(paths), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("logs rotate at the size cap and keep the newest content", async () => {
  const root = mkdtempSync(join(tmpdir(), "mistgram-daemon-"));
  try {
    const file = join(root, "server.log");
    const log = new RotatingLog(file, 100, 2);
    log.write(`${"a".repeat(80)}\n`);
    log.write(`${"b".repeat(80)}\n`);
    assert.ok(existsSync(`${file}.1`), "the first chunks should be rotated out");
    assert.match(tailFile(`${file}.1`), /a{50}/);
    assert.match(tailFile(`${file}.1`), /b{50}/);
    log.write(`${"c".repeat(80)}\n`);
    assert.match(tailFile(file), /c{50}/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("service definitions carry the restart and boot guarantees", () => {
  const ctx = {
    root: "/srv/mistgram",
    port: 1000,
    node: "/usr/bin/node",
    loader: "/srv/mistgram/node_modules/tsx/dist/loader.mjs",
    daemonEntry: "/srv/mistgram/src/daemon/index.ts",
    logs: { supervisor: "/srv/mistgram/.mistgram/daemon/logs/supervisor.log" },
    inhibitSleep: true,
  };
  const unit = systemdUnit(ctx);
  assert.match(unit, /Restart=always/);
  assert.match(unit, /StartLimitIntervalSec=0/);
  assert.match(unit, /WantedBy=default\.target/);
  assert.match(unit, /--inhibit-sleep/);
  assert.match(unit, /WorkingDirectory=\/srv\/mistgram/);

  const plist = launchdPlist(ctx);
  assert.match(plist, /<key>KeepAlive<\/key>\s*<true\/>/);
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);

  const wrapper = windowsWrapper(ctx);
  assert.match(wrapper, /:mistgram_loop/);
  assert.match(wrapper, /goto mistgram_loop/);
});
