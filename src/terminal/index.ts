import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { sleep } from "../util/async.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("terminal");

const MAX_SCROLLBACK = 256 * 1024;
const IDLE_TTL_MS = 30 * 60 * 1000;
const MIN_COLS = 20;
const MAX_COLS = 500;
const MIN_ROWS = 4;
const MAX_ROWS = 200;

export interface TerminalSpawnOptions {
  cwd: string;
  cols?: number;
  rows?: number;
}

interface ShellSpec {
  command: string;
  label: string;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function findScriptBinary(): string | null {
  if (process.platform === "win32") return null;
  for (const candidate of ["/usr/bin/script", "/bin/script", "/usr/local/bin/script"]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function resolveShell(): ShellSpec {
  if (process.platform === "win32") {
    return { command: process.env.ComSpec || "cmd.exe", label: "cmd.exe" };
  }
  const preferred = process.env.SHELL;
  const command =
    preferred && existsSync(preferred)
      ? preferred
      : existsSync("/bin/bash")
        ? "/bin/bash"
        : "/bin/sh";
  return { command, label: basename(command) };
}

function buildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    TERM_PROGRAM: "mistgram",
    FORCE_COLOR: "3",
    CLICOLOR_FORCE: "1",
  };
  delete env.NO_COLOR;
  // Agent sandboxes sometimes export a machine-readable prompt hook; keep the terminal human-readable.
  if (env.PROMPT_COMMAND?.includes("###PS1JSON###")) {
    delete env.PROMPT_COMMAND;
    env.PS1 = "\\[\\e[38;5;244m\\]\\w\\[\\e[0m\\] $ ";
  }
  return env;
}

type OutputListener = (chunk: string) => void;
type ExitListener = (code: number | null) => void;

export class TerminalSession {
  readonly id: string;
  readonly shell: string;
  readonly cwd: string;

  private proc: ChildProcessWithoutNullStreams | null = null;
  private generation = 0;
  private decoder = new StringDecoder("utf8");
  private buffer = "";
  private listeners = new Set<OutputListener>();
  private exitListeners = new Set<ExitListener>();
  private exitCode: number | null = null;
  private exited = false;
  private startedAt = Date.now();
  private lastActivity = Date.now();
  private cols: number;
  private rows: number;
  private ttyPath: string | null = null;
  private ttyFile: string;
  private disposed = false;

  attached = 0;

  constructor(id: string, options: TerminalSpawnOptions) {
    this.id = id;
    this.cwd = options.cwd;
    this.cols = clamp(options.cols ?? 100, MIN_COLS, MAX_COLS);
    this.rows = clamp(options.rows ?? 30, MIN_ROWS, MAX_ROWS);
    this.shell = resolveShell().label;
    this.ttyFile = join(tmpdir(), `mistgram-terminal-${id}-${Date.now()}.tty`);
    this.spawnShell();
  }

  get lastSeen(): number {
    return Math.max(this.lastActivity, this.startedAt);
  }

  get isExited(): boolean {
    return this.exited;
  }

  private spawnShell(): void {
    const spec = resolveShell();
    const env = buildEnv();
    const script = findScriptBinary();
    let command = spec.command;
    let args: string[] = process.platform === "win32" ? [] : ["-l"];

    if (script) {
      const startup = [
        `stty rows ${this.rows} cols ${this.cols} 2>/dev/null || true`,
        `tty > ${shQuote(this.ttyFile)} 2>/dev/null || true`,
        `exec ${shQuote(spec.command)} -l`,
      ].join("; ");
      command = script;
      args =
        process.platform === "darwin"
          ? ["-q", "/dev/null", "/bin/sh", "-c", startup]
          : ["-qfec", startup, "/dev/null"];
    }

    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(command, args, {
        cwd: this.cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
      });
    } catch (err) {
      this.finish(null, `Unable to start shell: ${(err as Error).message}`);
      return;
    }

    const generation = ++this.generation;
    this.proc = child;
    this.decoder = new StringDecoder("utf8");
    this.exited = false;
    this.exitCode = null;

    const current = () => generation === this.generation && !this.disposed;
    child.stdout.on("data", (chunk: Buffer) => {
      if (current()) this.receive(this.decoder.write(chunk));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (current()) this.receive(this.decoder.write(chunk));
    });
    child.on("error", (err) => {
      if (current()) this.finish(null, `Shell error: ${err.message}`);
    });
    child.on("close", (code) => {
      if (current()) this.finish(code);
    });

    if (script) void this.discoverTty(generation);
  }

  private async discoverTty(generation: number): Promise<void> {
    for (let attempt = 0; attempt < 60 && !this.disposed && generation === this.generation; attempt++) {
      const value = await readFile(this.ttyFile, "utf8").catch(() => null);
      if (value) {
        const path = value.trim();
        if (path.startsWith("/dev/")) {
          this.ttyPath = path;
          await unlink(this.ttyFile).catch(() => {});
          this.applySize();
          return;
        }
      }
      await sleep(50);
    }
    await unlink(this.ttyFile).catch(() => {});
  }

  private receive(text: string): void {
    if (!text) return;
    this.lastActivity = Date.now();
    this.buffer += text;
    if (this.buffer.length > MAX_SCROLLBACK) this.buffer = this.buffer.slice(this.buffer.length - MAX_SCROLLBACK);
    for (const listener of this.listeners) listener(text);
  }

  private finish(code: number | null, message?: string): void {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code;
    if (message) this.receive(`\r\n${message}\r\n`);
    for (const listener of this.exitListeners) listener(code);
  }

  write(data: string): void {
    if (this.exited || !this.proc || this.proc.stdin.destroyed) return;
    this.lastActivity = Date.now();
    this.proc.stdin.write(data);
  }

  resize(cols: number, rows: number): void {
    this.cols = clamp(cols, MIN_COLS, MAX_COLS);
    this.rows = clamp(rows, MIN_ROWS, MAX_ROWS);
    this.applySize();
  }

  private applySize(): void {
    if (!this.ttyPath || this.exited) return;
    const flag = process.platform === "darwin" ? "-f" : "-F";
    const child = spawn("stty", [flag, this.ttyPath, "rows", String(this.rows), "cols", String(this.cols)], {
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", () => {});
  }

  attach(onOutput: OutputListener, onExit: ExitListener): () => void {
    this.attached += 1;
    this.lastActivity = Date.now();
    if (this.buffer) onOutput(this.buffer);
    if (this.exited) onExit(this.exitCode);
    this.listeners.add(onOutput);
    this.exitListeners.add(onExit);
    return () => {
      this.attached = Math.max(0, this.attached - 1);
      this.lastActivity = Date.now();
      this.listeners.delete(onOutput);
      this.exitListeners.delete(onExit);
    };
  }

  restart(): void {
    this.kill();
    this.buffer = "";
    this.ttyPath = null;
    this.startedAt = Date.now();
    this.lastActivity = Date.now();
    this.spawnShell();
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    this.exitListeners.clear();
    this.kill();
    void unlink(this.ttyFile).catch(() => {});
  }

  private kill(): void {
    const child = this.proc;
    this.proc = null;
    if (!child || child.killed) return;
    try {
      if (process.platform === "win32") {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      } else if (child.pid) {
        process.kill(-child.pid, "SIGHUP");
      }
    } catch {
      child.kill("SIGHUP");
    }
  }
}

class TerminalManager {
  private sessions = new Map<string, TerminalSession>();
  private reaper: ReturnType<typeof setInterval>;

  constructor() {
    this.reaper = setInterval(() => this.reap(), 60_000);
    this.reaper.unref?.();
  }

  get(id: string, options: TerminalSpawnOptions): TerminalSession {
    const existing = this.sessions.get(id);
    if (existing && !existing.isExited) return existing;
    if (existing) {
      // A client coming back after the shell exited gets a fresh one; a still-connected client keeps the corpse.
      if (existing.attached > 0) return existing;
      existing.dispose();
      this.sessions.delete(id);
    }
    const session = new TerminalSession(id, options);
    this.sessions.set(id, session);
    log.info(`session ${id} started (${session.shell}) in ${options.cwd}`);
    return session;
  }

  private reap(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions) {
      if (session.attached > 0) continue;
      if (now - session.lastSeen < IDLE_TTL_MS) continue;
      session.dispose();
      this.sessions.delete(id);
      log.info(`session ${id} reaped after idle timeout`);
    }
  }

  disposeAll(): void {
    for (const session of this.sessions.values()) session.dispose();
    this.sessions.clear();
    clearInterval(this.reaper);
  }
}

export const terminals = new TerminalManager();
