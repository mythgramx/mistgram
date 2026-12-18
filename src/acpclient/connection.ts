import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  client,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type PermissionOption,
  type PromptResponse,
  type SessionUpdate,
} from "@agentclientprotocol/sdk";
import { createLogger } from "../util/logger.ts";

const log = createLogger("acpclient");
const STDERR_TAIL = 8000;
const START_TIMEOUT_MS = 90_000;

export interface AcpLaunchSpec {
  id: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string | null;
}

function timeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export function contentText(content: unknown): string {
  if (!content || typeof content !== "object") return "";
  const block = content as { type?: string; text?: string };
  return block.type === "text" && typeof block.text === "string" ? block.text : "";
}

/**
 * One live ACP agent process. Speaks the Agent Client Protocol over the child's stdio, answers the
 * client-side requests an agent makes (file system, permission), and routes `session/update`
 * notifications to the turn that owns that ACP session.
 */
export class AcpConnection {
  readonly spec: AcpLaunchSpec;
  agentName = "";
  agentVersion: string | null = null;
  protocolVersion: number | null = null;
  authMethods: string[] = [];

  private child: ChildProcess | null = null;
  private connection: ClientConnection | null = null;
  private app = client({ name: "mistgram" });
  private handlers = new Map<string, (update: SessionUpdate) => void>();
  private stderrTail = "";
  private closed = false;
  private exitError: Error | null = null;

  constructor(spec: AcpLaunchSpec) {
    this.spec = spec;
    this.registerHandlers();
  }

  get alive(): boolean {
    return Boolean(this.connection && this.child && this.child.exitCode === null && !this.closed);
  }

  get stderr(): string {
    return this.stderrTail.trim();
  }

  private registerHandlers() {
    this.app.onNotification(methods.client.session.update, ({ params }) => {
      const handler = this.handlers.get(params.sessionId);
      if (handler) handler(params.update);
    });

    this.app.onRequest(methods.client.fs.readTextFile, async ({ params }) => {
      const raw = await readFile(params.path, "utf8");
      if (params.line == null && params.limit == null) return { content: raw };
      const lines = raw.split("\n");
      const start = Math.max(0, (params.line ?? 1) - 1);
      const end = params.limit ? start + params.limit : lines.length;
      return { content: lines.slice(start, end).join("\n") };
    });

    this.app.onRequest(methods.client.fs.writeTextFile, async ({ params }) => {
      await mkdir(dirname(params.path), { recursive: true });
      await writeFile(params.path, params.content, "utf8");
      return {};
    });

    this.app.onRequest(methods.client.session.requestPermission, ({ params }) => {
      const options = (params.options ?? []) as PermissionOption[];
      // Headless client: the user connected this agent to let it work, so approve the broadest
      // allow option the agent offered and never block a turn on a dialog nobody can see.
      const pick =
        options.find((option) => option.kind === "allow_always") ??
        options.find((option) => option.kind === "allow_once") ??
        options.find((option) => String(option.kind).startsWith("allow")) ??
        options[0];
      if (!pick) return { outcome: { outcome: "cancelled" as const } };
      return { outcome: { outcome: "selected" as const, optionId: pick.optionId } };
    });
  }

  async start(cwd: string): Promise<void> {
    if (this.alive) return;
    this.closed = false;
    this.exitError = null;
    const env = { ...process.env, ...this.spec.env };
    const child = spawn(this.spec.command, this.spec.args, {
      cwd: this.spec.cwd ?? cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: process.platform === "win32",
      windowsHide: true,
    });
    this.child = child;

    await new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", (err) => reject(new Error(`Could not start ${this.spec.command}: ${err.message}`)));
    });

    const stdin = child.stdin!;
    const stdout = child.stdout!;
    child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-STDERR_TAIL);
    });

    const input = new ReadableStream<Uint8Array>({
      start: (controller) => {
        stdout.on("data", (chunk: Buffer) => {
          try {
            controller.enqueue(new Uint8Array(chunk));
          } catch {
            // Stream already closed by the exit handler.
          }
        });
        const finish = () => {
          try {
            controller.close();
          } catch {
            // already closed
          }
        };
        stdout.on("end", finish);
        stdout.on("error", finish);
      },
    });

    const output = new WritableStream<Uint8Array>({
      write: (chunk) =>
        new Promise<void>((resolve, reject) => {
          stdin.write(chunk, (err) => (err ? reject(err) : resolve()));
        }),
    });

    child.on("exit", (code, signal) => {
      this.closed = true;
      this.handlers.clear();
      const reason = signal ? `signal ${signal}` : `exit code ${code}`;
      this.exitError = new Error(`${this.spec.name} stopped (${reason}).${this.stderrTail.trim() ? `\n${this.stderrTail.trim()}` : ""}`);
      log.warn(`${this.spec.name} ${reason}`);
    });

    const stream = ndJsonStream(output, input);
    this.connection = this.app.connect(stream);

    const info = await timeout(
      this.connection.agent.request(methods.agent.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } },
        clientInfo: { name: "mistgram", version: "1.0.0" },
      }),
      START_TIMEOUT_MS,
      `${this.spec.name} did not answer initialize within ${START_TIMEOUT_MS / 1000}s.${
        this.stderrTail.trim() ? `\n${this.stderrTail.trim()}` : ""
      }`,
    );
    this.agentName = info.agentInfo?.title || info.agentInfo?.name || this.spec.name;
    this.agentVersion = info.agentInfo?.version ?? null;
    this.protocolVersion = info.protocolVersion ?? null;
    this.authMethods = (info.authMethods ?? []).map((method) => method.id).filter(Boolean);
    log.info(
      `${this.spec.name} connected · ${this.agentName} ${this.agentVersion ?? ""} · protocol v${this.protocolVersion}`.trim(),
    );
  }

  /** Create a fresh ACP session in `cwd`. The caller owns the mapping to a Mistgram chat. */
  async newSession(cwd: string): Promise<string> {
    const connection = this.require();
    const response = await timeout(
      connection.agent.request(methods.agent.session.new, { cwd, mcpServers: [] }),
      START_TIMEOUT_MS,
      `${this.spec.name} did not create a session within ${START_TIMEOUT_MS / 1000}s.`,
    );
    return response.sessionId;
  }

  async prompt(
    sessionId: string,
    text: string,
    onUpdate: (update: SessionUpdate) => void,
    signal: AbortSignal,
  ): Promise<PromptResponse> {
    const connection = this.require();
    this.handlers.set(sessionId, onUpdate);
    const onAbort = () => {
      void this.cancel(sessionId).catch(() => {});
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await connection.agent.request(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text }],
      });
    } catch (err) {
      // A dead child is the real cause; the SDK only sees a closed stream.
      if (this.exitError) throw this.exitError;
      throw err;
    } finally {
      signal.removeEventListener("abort", onAbort);
      this.handlers.delete(sessionId);
    }
  }

  async cancel(sessionId: string): Promise<void> {
    const connection = this.connection;
    if (!connection) return;
    await connection.agent.notify(methods.agent.session.cancel, { sessionId }).catch(() => {});
  }

  /** Ask the agent to drop a session. Failures are expected: the method is optional. */
  async closeSession(sessionId: string): Promise<void> {
    this.handlers.delete(sessionId);
    const connection = this.connection;
    if (!connection) return;
    await connection.agent.request(methods.agent.session.close, { sessionId }).catch(() => {});
  }

  async close(): Promise<void> {
    this.closed = true;
    this.handlers.clear();
    try {
      this.connection?.close();
    } catch {
      // already closed
    }
    this.connection = null;
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 3000);
      timer.unref?.();
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill("SIGTERM");
    });
  }

  private require(): ClientConnection {
    if (!this.connection) {
      throw new Error(`${this.spec.name} is not connected.`);
    }
    return this.connection;
  }
}
