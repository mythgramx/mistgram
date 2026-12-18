import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { platform } from "node:os";
import { externalPiperUrl, voicePaths } from "./paths.ts";
import { existingEnv, probePiper, type PythonEnv } from "./installer.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("voice-server");
const isWin = platform() === "win32";
const LOG_LIMIT_BYTES = 1_000_000;
const LOG_TAIL_LINES = 200;
const START_TIMEOUT_MS = 90_000;

export interface ServerState {
  running: boolean;
  port: number | null;
  baseUrl: string | null;
  pid: number | null;
  startedAt: number | null;
  piperVersion: string | null;
  /** True when MISTGRAM_PIPER_URL points at a server Mistgram did not start. */
  external: boolean;
  error: string | null;
}

export class PiperNotInstalledError extends Error {
  constructor(message = "Piper TTS is not installed. Install it in Settings → Voice.") {
    super(message);
    this.name = "PiperNotInstalledError";
  }
}

function tcpInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host: "127.0.0.1" });
    const done = (value: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(400, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

async function pickPort(preferred: number): Promise<number> {
  for (let offset = 0; offset < 25; offset++) {
    const port = preferred + offset;
    if (port > 65_535) break;
    if (!(await tcpInUse(port))) return port;
    // A leftover Mistgram server on that port is adopted before this point; anything else moves on.
  }
  throw new Error(`No free port near ${preferred}. Change the port in Settings → Voice.`);
}

export class PiperServer {
  private child: ChildProcess | null = null;
  private state: ServerState = {
    running: false,
    port: null,
    baseUrl: null,
    pid: null,
    startedAt: null,
    piperVersion: null,
    external: false,
    error: null,
  };
  private tail: string[] = [];
  private starting: Promise<ServerState> | null = null;
  private stopping = false;

  get current(): ServerState {
    return { ...this.state };
  }

  get logTail(): string[] {
    return [...this.tail];
  }

  /** Copy the server script out of the package and return its path. */
  private ensureScript(): string {
    const source = readFileSync(new URL("./piper_server.py", import.meta.url), "utf8");
    mkdirSync(voicePaths.root, { recursive: true });
    const existing = existsSync(voicePaths.script) ? readFileSync(voicePaths.script, "utf8") : null;
    if (existing !== source) {
      writeFileSync(voicePaths.script, source, "utf8");
      log.info(`wrote ${voicePaths.script}`);
    }
    return voicePaths.script;
  }

  private note(line: string) {
    // Strip NUL bytes without a control-character regex (lint forbids them).
    const clean = line.split(String.fromCharCode(0)).join("").trimEnd();
    if (!clean) return;
    this.tail.push(clean);
    if (this.tail.length > LOG_TAIL_LINES) this.tail.shift();
    try {
      mkdirSync(voicePaths.root, { recursive: true });
      if (existsSync(voicePaths.log) && statSync(voicePaths.log).size > LOG_LIMIT_BYTES) {
        renameSync(voicePaths.log, `${voicePaths.log}.1`);
      }
      appendFileSync(voicePaths.log, `${clean}\n`, "utf8");
    } catch {
      // Logging must never break the server.
    }
  }

  private writeStateFile(env: PythonEnv | null) {
    try {
      writeFileSync(
        voicePaths.serverFile,
        `${JSON.stringify(
          {
            pid: this.state.pid,
            port: this.state.port,
            baseUrl: this.state.baseUrl,
            startedAt: this.state.startedAt,
            python: env?.python ?? null,
            mode: env?.mode ?? null,
            voicesDir: voicePaths.voices,
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
    } catch {
      // Observability only.
    }
  }

  async health(baseUrl: string): Promise<{ ok: boolean; piper: string | null }> {
    try {
      const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(2000) });
      if (!res.ok) return { ok: false, piper: null };
      const body = (await res.json()) as { status?: string; piper?: string };
      return { ok: body.status === "healthy", piper: typeof body.piper === "string" ? body.piper : null };
    } catch {
      return { ok: false, piper: null };
    }
  }

  /**
   * Ensure a healthy server and return its base URL. Concurrent callers share one start.
   */
  async ensure(preferredPort = 5180, voiceId: string | null = null): Promise<string> {
    const external = externalPiperUrl();
    if (external) {
      const healthy = await this.health(external);
      if (!healthy.ok) {
        throw new Error(`MISTGRAM_PIPER_URL (${external}) is not answering /health.`);
      }
      this.state = {
        running: true,
        port: Number(new URL(external).port || 80),
        baseUrl: external,
        pid: null,
        startedAt: this.state.startedAt ?? Date.now(),
        piperVersion: healthy.piper,
        external: true,
        error: null,
      };
      return external;
    }

    if (this.state.running && this.state.baseUrl) {
      const healthy = await this.health(this.state.baseUrl);
      if (healthy.ok) return this.state.baseUrl;
      this.state.running = false;
    }

    if (this.starting) return (await this.starting).baseUrl ?? "";
    this.starting = this.start(preferredPort, voiceId).finally(() => {
      this.starting = null;
    });
    const state = await this.starting;
    if (!state.baseUrl) throw new Error(state.error ?? "The Piper server did not start.");
    return state.baseUrl;
  }

  async start(preferredPort = 5180, voiceId: string | null = null): Promise<ServerState> {
    const env = await existingEnv();
    if (!env) throw new PiperNotInstalledError();
    const probe = await probePiper(env);
    if (!probe.ok) {
      throw new PiperNotInstalledError(
        `The Piper environment is present but broken (${probe.error ?? "import failed"}). Reinstall it in Settings → Voice.`,
      );
    }

    const script = this.ensureScript();
    mkdirSync(voicePaths.voices, { recursive: true });
    mkdirSync(voicePaths.audio, { recursive: true });

    const port = await pickPort(preferredPort);
    const args = [
      script,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--voices-dir",
      voicePaths.voices,
    ];
    if (voiceId) args.push("--default-voice", voiceId);

    this.note(`starting ${env.python} ${args.join(" ")}`);
    const child = spawn(env.python, args, {
      cwd: voicePaths.root,
      env: { ...process.env, ...env.env, PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      shell: isWin,
    });
    this.child = child;
    this.state = {
      running: false,
      port,
      baseUrl: `http://127.0.0.1:${port}`,
      pid: child.pid ?? null,
      startedAt: Date.now(),
      piperVersion: probe.version,
      external: false,
      error: null,
    };
    this.writeStateFile(env);

    const capture = (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) this.note(line);
    };
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);
    child.on("error", (err) => {
      this.note(`process error: ${err.message}`);
    });
    child.on("exit", (code, signal) => {
      this.note(`server exited (${signal ?? `code ${code}`})`);
      const wasStopping = this.stopping;
      this.state.running = false;
      this.state.pid = null;
      this.child = null;
      if (!wasStopping && !this.state.error) {
        this.state.error = `The Piper server exited (${signal ?? `code ${code}`}). See the log for details.`;
      }
    });

    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (!this.child) break;
      const healthy = await this.health(this.state.baseUrl!);
      if (healthy.ok) {
        this.state.running = true;
        this.state.piperVersion = healthy.piper ?? probe.version;
        this.state.error = null;
        this.writeStateFile(env);
        log.info(`piper server ready on ${this.state.baseUrl}`);
        return this.current;
      }
      await new Promise((resolve) => setTimeout(resolve, 350));
    }

    const detail = this.tail.slice(-6).join(" | ");
    await this.stop();
    this.state.error = `The Piper server did not become healthy${
      detail ? `: ${detail}` : ". Check that the Python environment still has piper-tts installed."
    }`;
    throw new Error(this.state.error);
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.stopping = true;
    this.child = null;
    this.state.running = false;
    this.state.pid = null;
    try {
      if (child && child.exitCode === null) {
        await new Promise<void>((resolve) => {
          const finish = () => resolve();
          const timer = setTimeout(() => {
            try {
              if (isWin) spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
              else child.kill("SIGKILL");
            } catch {
              // The process may already be gone.
            }
            resolve();
          }, 5000);
          timer.unref?.();
          child.once("exit", () => {
            clearTimeout(timer);
            finish();
          });
          try {
            if (isWin) spawn("taskkill", ["/PID", String(child.pid), "/T"], { windowsHide: true });
            else child.kill("SIGTERM");
          } catch {
            clearTimeout(timer);
            finish();
          }
        });
        this.note("server stopped");
      }
    } finally {
      this.stopping = false;
    }
  }

  async restart(preferredPort = 5180, voiceId: string | null = null): Promise<ServerState> {
    await this.stop();
    return this.start(preferredPort, voiceId);
  }
}

export const piperServer = new PiperServer();
