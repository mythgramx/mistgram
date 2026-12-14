import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { z } from "zod";
import fg from "fast-glob";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute, isIgnoredDir, looksBinary } from "../../util/fs.ts";

export const schema = z.object({
  pattern: z.string().min(1).describe("Regular expression to search for in file contents."),
  path: z.string().optional().describe("Absolute directory to search within. Defaults to the session workspace."),
  include: z.string().optional().describe("Glob to filter searched files, e.g. '*.ts' or 'src/**'."),
});

const MAX_MATCHES = 50;
const IGNORES = ["**/node_modules/**", "**/.git/**", "**/dist/**", "**/build/**", "**/.mistgram/**", "**/.mythgram/**", "**/coverage/**", "**/.venv/**"];

function runRg(args: string[], cwd: string): Promise<{ code: number; stdout: string; missing: boolean }> {
  return new Promise((resolve) => {
    const child = spawn("rg", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.on("error", () => resolve({ code: -1, stdout: "", missing: true }));
    child.on("close", (code) => resolve({ code: code ?? 0, stdout, missing: false }));
  });
}

export const grep = defineTool({
  name: "grep",
  description:
    "Fast regex search that finds exact pattern matches inside files or directories using ripgrep when available. Results are capped at 50 matches and formatted as path:line:content. Use `include` to filter by file type (e.g. '*.ts', '*.{ts,tsx}', 'src/**'). Prefer this over glob when you know the exact text or symbol to find.",
  schema,
  readOnly: true,
  async execute(args, ctx) {
    const root = args.path ? requireAbsolute(args.path, "path") : ctx.workspace;
    const info = await stat(root).catch(() => null);
    if (!info) return fail(`Path not found: ${root}`);

    const rgArgs = ["--line-number", "--no-heading", "--color", "never", "--hidden", "--max-columns", "400", "--max-count", String(MAX_MATCHES)];
    for (const ig of IGNORES) rgArgs.push("--glob", `!${ig}`);
    if (args.include) rgArgs.push("--glob", args.include);
    rgArgs.push("--regexp", args.pattern, "--", root);
    const rg = await runRg(rgArgs, root);
    if (!rg.missing) {
      const lines = rg.stdout.split("\n").filter(Boolean).slice(0, MAX_MATCHES);
      if (!lines.length) return ok(`No matches for /${args.pattern}/ in ${root}`);
      return ok(`${lines.join("\n")}${lines.length >= MAX_MATCHES ? `\n[truncated at ${MAX_MATCHES} matches]` : ""}`);
    }

    let re: RegExp;
    try {
      re = new RegExp(args.pattern);
    } catch (err) {
      return fail(`Invalid regular expression: ${(err as Error).message}`);
    }
    const files = await fg(args.include ?? "**/*", {
      cwd: root,
      absolute: true,
      onlyFiles: true,
      dot: true,
      followSymbolicLinks: false,
      ignore: IGNORES.map((i) => i.replace(/^\*\*\//, "**/")),
    });
    const out: string[] = [];
    for (const file of files.slice(0, 6000)) {
      if (out.length >= MAX_MATCHES) break;
      const parts = file.split(/[\\/]/);
      if (parts.some((p) => isIgnoredDir(p))) continue;
      let text: string;
      try {
        const s = await stat(file);
        if (s.size > 4 * 1024 * 1024) continue;
        const buf = await readFile(file);
        if (looksBinary(buf)) continue;
        text = buf.toString("utf8");
      } catch {
        continue;
      }
      const lines = text.split("\n");
      for (let i = 0; i < lines.length && out.length < MAX_MATCHES; i++) {
        if (re.test(lines[i])) out.push(`${file}:${i + 1}:${lines[i].slice(0, 400)}`);
      }
    }
    if (!out.length) return ok(`No matches for /${args.pattern}/ in ${root}`);
    return ok(`${out.join("\n")}${out.length >= MAX_MATCHES ? `\n[truncated at ${MAX_MATCHES} matches]` : ""}`);
  },
});
