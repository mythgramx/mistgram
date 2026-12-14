import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { platform } from "node:os";

const isWin = platform() === "win32";

interface Running {
  marker: string;
  stdout: string;
  stderr: string;
  onData?: (chunk: string, stream: "stdout" | "stderr") => void;
  resolve: (r: { stdout: string; stderr: string; code: number }) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * A real persistent shell: one long-lived child process per logical session, so `cd`,
 * exported variables and background jobs survive between tool calls. Cross-platform:
 * bash/sh on POSIX, cmd.exe on Windows.
 */
export class ShellSession {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private errBuffer = "";
  private running: Running | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private cwd: string,
    private name: string,
  ) {}

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.child && this.child.exitCode === null) return this.child;
    const cmd = isWin ? process.env.COMSPEC || "cmd.exe" : process.env.SHELL || "/bin/bash";
    const args = isWin ? ["/Q", "/D"] : [];
    const child = spawn(cmd, args, {
      cwd: this.cwd,
      env: { ...process.env, TERM: "dumb", PS1: "", PS2: "", PAGER: "cat", GIT_PAGER: "cat" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    }) as ChildProcessWithoutNullStreams;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.consume(chunk, "stdout"));
    child.stderr.on("data", (chunk: string) => this.consume(chunk, "stderr"));
    child.on("exit", (code) => {
      const running = this.running;
      this.running = null;
      this.child = null;
      if (running) {
        clearTimeout(running.timer);
        running.resolve({ stdout: running.stdout, stderr: running.stderr, code: code ?? 1 });
      }
    });
    child.stdin.on("error", () => {});
    this.child = child;
    return child;
  }

  private consume(chunk: string, stream: "stdout" | "stderr") {
    const running = this.running;
    if (!running) return;
    if (stream === "stdout") {
      this.buffer += chunk;
      const idx = this.buffer.indexOf(`${running.marker}:`);
      if (idx !== -1) {
        const after = this.buffer.slice(idx + running.marker.length + 1);
        const nl = after.search(/\r?\n/);
        if (nl !== -1) {
          const code = Number(after.slice(0, nl).trim()) || 0;
          const visible = this.buffer.slice(0, idx);
          running.stdout += visible;
          if (visible) running.onData?.(visible, "stdout");
          clearTimeout(running.timer);
          this.running = null;
          this.buffer = "";
          this.errBuffer = "";
          running.resolve({ stdout: running.stdout, stderr: running.stderr, code });
          return;
        }
        return;
      }
      // Hold back a small tail so a partially-received marker is never streamed to the UI.
      const safe = Math.max(0, this.buffer.length - (running.marker.length + 12));
      if (safe > 0) {
        const visible = this.buffer.slice(0, safe);
        this.buffer = this.buffer.slice(safe);
        running.stdout += visible;
        running.onData?.(visible, "stdout");
      }
      return;
    }
    running.stderr += chunk;
    running.onData?.(chunk, "stderr");
  }

  run(
    command: string,
    timeoutMs: number,
    onData?: (chunk: string, stream: "stdout" | "stderr") => void,
  ): Promise<{ stdout: string; stderr: string; code: number }> {
    const task = async () => {
      const child = this.ensure();
      const marker = `__MISTGRAM_DONE_${randomBytes(6).toString("hex")}__`;
      this.buffer = "";
      return new Promise<{ stdout: string; stderr: string; code: number }>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.running = null;
          this.kill();
          reject(new Error(`Command timed out after ${Math.round(timeoutMs / 1000)}s and the shell was reset`));
        }, timeoutMs);
        this.running = { marker, stdout: "", stderr: "", onData, resolve, reject, timer };
        const wrapped = isWin
          ? `${command}\r\n& echo ${marker}:%errorlevel%\r\n`
          : `${command}\nprintf "\\n%s:%s\\n" "${marker}" "$?"\n`;
        child.stdin.write(wrapped);
      });
    };
    const result = this.chain.then(task, task);
    this.chain = result.catch(() => undefined);
    return result;
  }

  kill() {
    if (this.child) {
      try {
        if (isWin) this.child.kill();
        else this.child.kill("SIGKILL");
      } catch {}
    }
    this.child = null;
    this.running = null;
    this.buffer = "";
  }
}

const sessions = new Map<string, ShellSession>();

export function getShell(key: string, cwd: string): ShellSession {
  let shell = sessions.get(key);
  if (!shell) {
    shell = new ShellSession(cwd, key);
    sessions.set(key, shell);
  }
  return shell;
}

export function killSessionShells(sessionId: string) {
  for (const [key, shell] of sessions) {
    if (key.startsWith(`${sessionId}:`)) {
      shell.kill();
      sessions.delete(key);
    }
  }
}

export function killAllShells() {
  for (const shell of sessions.values()) shell.kill();
  sessions.clear();
}

/** Start a detached background command and return its PID. */
export function runInBackground(command: string, cwd: string): number | undefined {
  const cmd = isWin ? process.env.COMSPEC || "cmd.exe" : process.env.SHELL || "/bin/bash";
  const args = isWin ? ["/D", "/S", "/C", command] : ["-lc", command];
  const child = spawn(cmd, args, { cwd, detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  return child.pid;
}
