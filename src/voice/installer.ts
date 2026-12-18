import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { platform } from "node:os";
import { voicePaths } from "./paths.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("voice-install");
const isWin = platform() === "win32";

/** The API surface this integration relies on (`PiperVoice`, `SynthesisConfig`, `piper_tts`). */
const PIPER_REQUIREMENT = "piper-tts>=1.9,<2";

export type EnvMode = "venv" | "target";

export interface PythonEnv {
  mode: EnvMode;
  /** Interpreter that runs the server. */
  python: string;
  /** Extra environment needed to import piper_tts (`PYTHONPATH` for `target` mode). */
  env: Record<string, string>;
  /** Directory pip installed into. */
  installDir: string;
  createdAt: number;
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface InstallProgress {
  phase: string;
  /** 0..1, or null when the step has no measurable progress. */
  progress: number | null;
  line?: string;
}

function run(
  command: string,
  args: string[],
  opts: { env?: Record<string, string>; timeoutMs?: number; cwd?: string } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    const cwd = opts.cwd ?? voicePaths.root;
    const child = spawn(command, args, {
      cwd: existsSync(cwd) ? cwd : process.cwd(),
      env: { ...process.env, ...opts.env, PIP_DISABLE_PIP_VERSION_CHECK: "1", PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      shell: isWin,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, opts.timeoutMs ?? 15 * 60_000);
    timer.unref?.();
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.length > 400_000) stdout = stdout.slice(-200_000);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 400_000) stderr = stderr.slice(-200_000);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: 127, stdout, stderr: `${stderr}\n${err.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function readEnvFile(): PythonEnv | null {
  try {
    const parsed = JSON.parse(readFileSync(voicePaths.envFile, "utf8")) as PythonEnv;
    if (parsed && (parsed.mode === "venv" || parsed.mode === "target") && typeof parsed.python === "string") {
      return parsed;
    }
  } catch {
    // No usable record: the environment will be created again.
  }
  return null;
}

function venvPython(): string {
  return isWin ? join(voicePaths.env, "Scripts", "python.exe") : join(voicePaths.env, "bin", "python");
}

/** Interpreter candidates, most specific first. `MISTGRAM_PYTHON` wins for custom installs. */
function pythonCandidates(): string[] {
  const explicit = process.env.MISTGRAM_PYTHON?.trim();
  if (explicit) return [explicit];
  return isWin ? ["python", "py"] : ["python3", "python"];
}

async function findSystemPython(): Promise<{ python: string; version: string } | null> {
  for (const candidate of pythonCandidates()) {
    const args = candidate === "py" ? ["-3", "--version"] : ["--version"];
    const result = await run(candidate, args, { timeoutMs: 20_000 });
    if (result.code === 0) {
      const version = `${result.stdout}${result.stderr}`.trim().replace(/^Python\s*/i, "");
      if (version) return { python: candidate, version };
    }
  }
  return null;
}

async function pipWorks(python: string): Promise<boolean> {
  const result = await run(python, ["-m", "pip", "--version"], { timeoutMs: 60_000 });
  return result.code === 0;
}

async function ensurePip(python: string, report: (p: InstallProgress) => void): Promise<boolean> {
  if (await pipWorks(python)) return true;
  report({ phase: "Bootstrapping pip", progress: 0.12, line: "pip is missing, running ensurepip" });
  const result = await run(python, ["-m", "ensurepip", "--upgrade"], { timeoutMs: 180_000 });
  if (result.code === 0 && (await pipWorks(python))) return true;
  return false;
}

function envFor(env: PythonEnv): Record<string, string> {
  return env.env;
}

/** Import check that also reports the installed version. */
export async function probePiper(env: PythonEnv): Promise<{ ok: boolean; version: string | null; error: string | null }> {
  const script =
    "import json,sys\n" +
    "try:\n" +
    "    import piper_tts\n" +
    "    from piper_tts import PiperVoice, SynthesisConfig\n" +
    "    from importlib.metadata import version\n" +
    "    print(json.dumps({'version': version('piper-tts')}))\n" +
    "except Exception as exc:\n" +
    "    print(json.dumps({'error': str(exc)}))\n" +
    "    sys.exit(3)\n";
  const result = await run(env.python, ["-c", script], { env: envFor(env), timeoutMs: 120_000 });
  const line = result.stdout.trim().split("\n").filter(Boolean).pop() ?? "";
  try {
    const parsed = JSON.parse(line) as { version?: string; error?: string };
    if (result.code === 0 && parsed.version) return { ok: true, version: parsed.version, error: null };
    return { ok: false, version: null, error: parsed.error ?? result.stderr.trim() ?? "piper_tts is not importable" };
  } catch {
    return {
      ok: false,
      version: null,
      error: (result.stderr || result.stdout || "piper_tts is not importable").trim().slice(0, 600),
    };
  }
}

/** An environment recorded by a previous install, when it still works. */
export async function existingEnv(): Promise<PythonEnv | null> {
  const env = readEnvFile();
  if (!env) return null;
  if (env.mode === "venv" && !existsSync(env.python)) return null;
  if (env.mode === "target" && !existsSync(env.installDir)) return null;
  return env;
}

export interface InstallResult {
  env: PythonEnv;
  version: string;
  log: string[];
}

/**
 * Create a Python environment with `piper-tts` installed.
 *
 * A venv is preferred because it is self-contained. Debian images often ship Python without
 * `ensurepip`, so a `pip --target` folder is the fallback: same interpreter, packages on
 * `PYTHONPATH`. Nothing is installed system-wide, and uninstall is `rm -rf <datadir>/voice/env*`.
 */
export async function installPiper(report: (p: InstallProgress) => void): Promise<InstallResult> {
  const lines: string[] = [];
  const note = (line: string) => {
    const clean = line.trim();
    if (!clean) return;
    lines.push(clean);
    if (lines.length > 400) lines.shift();
    report({ phase: "Installing piper-tts", progress: null, line: clean });
  };

  report({ phase: "Detecting Python", progress: 0.05 });
  mkdirSync(voicePaths.root, { recursive: true });
  const system = await findSystemPython();
  if (!system) {
    throw new Error(
      "Python 3 was not found. Install Python 3.9 or newer (python3 on PATH, or set MISTGRAM_PYTHON) and try again.",
    );
  }
  note(`Python ${system.version} (${system.python})`);

  const previous = await existingEnv();
  if (previous) {
    const probe = await probePiper(previous);
    if (probe.ok && probe.version) {
      report({ phase: "Piper is already installed", progress: 1 });
      return { env: previous, version: probe.version, log: lines };
    }
  }

  if (!(await ensurePip(system.python, report))) {
    throw new Error(
      "pip is not available for this Python. Install it (for example `sudo apt install python3-pip` or `python3 -m ensurepip`) and try again.",
    );
  }

  report({ phase: "Preparing the Python environment", progress: 0.2 });
  let env: PythonEnv | null = null;
  const venvResult = await run(system.python, ["-m", "venv", voicePaths.env], { timeoutMs: 180_000 });
  if (venvResult.code === 0 && existsSync(venvPython())) {
    env = { mode: "venv", python: venvPython(), env: {}, installDir: voicePaths.env, createdAt: Date.now() };
    note(`created a virtual environment at ${voicePaths.env}`);
  } else {
    note(`venv creation failed (${(venvResult.stderr || venvResult.stdout).trim().slice(0, 300)})`);
    note("falling back to a pip --target install");
    mkdirSync(voicePaths.sitePackages, { recursive: true });
    env = {
      mode: "target",
      python: system.python,
      env: { PYTHONPATH: [voicePaths.sitePackages, process.env.PYTHONPATH].filter(Boolean).join(isWin ? ";" : ":") },
      installDir: voicePaths.sitePackages,
      createdAt: Date.now(),
    };
  }

  const pipArgs =
    env.mode === "venv"
      ? ["-m", "pip", "install", "--upgrade", "--no-input", PIPER_REQUIREMENT]
      : ["-m", "pip", "install", "--upgrade", "--no-input", "--target", voicePaths.sitePackages, PIPER_REQUIREMENT];

  report({ phase: "Installing piper-tts", progress: 0.3 });
  const install = await run(env.python, pipArgs, { env: envFor(env), timeoutMs: 30 * 60_000 });
  for (const line of `${install.stdout}\n${install.stderr}`.split(/\r?\n/)) note(line);
  if (install.code !== 0) {
    throw new Error(
      `pip could not install ${PIPER_REQUIREMENT}:\n${(install.stderr || install.stdout).trim().slice(-1200)}`,
    );
  }

  report({ phase: "Verifying the installation", progress: 0.92 });
  const probe = await probePiper(env);
  if (!probe.ok) {
    throw new Error(`piper-tts was installed but cannot be imported: ${probe.error ?? "unknown error"}`);
  }

  writeFileSync(voicePaths.envFile, `${JSON.stringify(env, null, 2)}\n`, "utf8");
  report({ phase: "Installed", progress: 1 });
  log.info(`piper-tts ${probe.version} installed in ${env.installDir} (${env.mode})`);
  return { env, version: probe.version ?? "unknown", log: lines };
}

/** Delete the environment records and folders. Voices are kept. */
export async function uninstallPiper(): Promise<void> {
  const { rm } = await import("node:fs/promises");
  await rm(voicePaths.env, { recursive: true, force: true }).catch(() => {});
  await rm(voicePaths.sitePackages, { recursive: true, force: true }).catch(() => {});
  await rm(voicePaths.envFile, { force: true }).catch(() => {});
}
