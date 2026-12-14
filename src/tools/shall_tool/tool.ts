import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { getShell, runInBackground } from "./shell.ts";

export const schema = z.object({
  command: z.string().describe("The shell command to run, e.g. 'npm install', 'ls -la', 'node script.js'."),
  session_name: z.string().optional().describe("Logical shell session label. Commands in the same session share cwd and env. Default: 'default'."),
  timeout: z.number().int().min(1).max(180).optional().describe("Timeout in seconds, max 180. Default: 60."),
  wait_for_output: z
    .boolean()
    .optional()
    .describe("If true (default) wait for the command and return stdout/stderr/exit_code. If false, start it in the background and return the PID immediately."),
});

export const shallTool = defineTool({
  name: "shall_tool",
  description:
    "Execute a shell command in a persistent shell session on the user's computer. The session keeps its working directory and environment between calls. stdout and stderr stream live. Join multiple commands with ';' or '&&'. For long-running tasks set wait_for_output=false to start in the background and get the PID. Maximum timeout is 180 seconds.",
  schema,
  async execute(args, ctx) {
    const name = args.session_name?.trim() || "default";
    const timeoutMs = Math.min(args.timeout ?? 60, 180) * 1000;

    if (args.wait_for_output === false) {
      const pid = runInBackground(args.command, ctx.workspace);
      if (!pid) return fail("Failed to start the background command.");
      return ok(`Started in background (session "${name}"). PID: ${pid}\nCommand: ${args.command}`);
    }

    const shell = getShell(`${ctx.sessionId}:${name}`, ctx.workspace);
    const started = Date.now();
    try {
      const result = await shell.run(args.command, timeoutMs, (chunk, stream) => ctx.onProgress?.(chunk, stream));
      const duration = ((Date.now() - started) / 1000).toFixed(2);
      const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
      const header = `[exit code: ${result.code} | ${duration}s | session: ${name}]`;
      const body = output.length > 60_000 ? `${output.slice(0, 60_000)}\n… [output truncated]` : output;
      const text = `${header}\n${body || "(no output)"}`;
      return result.code === 0 ? ok(text) : { output: text, isError: true };
    } catch (err) {
      return fail(`Command failed: ${(err as Error).message}`);
    }
  },
});
