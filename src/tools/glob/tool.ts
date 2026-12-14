import { z } from "zod";
import fg from "fast-glob";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute } from "../../util/fs.ts";
import { stat } from "node:fs/promises";

export const schema = z.object({
  pattern: z.string().min(1).describe("Glob pattern, e.g. '**/*.ts', '*.json', 'src/**'."),
  path: z.string().optional().describe("Absolute directory to search in. Defaults to the session workspace."),
});

export const glob = defineTool({
  name: "glob",
  description:
    "Find files and directories matching a glob pattern, recursively, up to 100 results. Use this to locate files by name or extension before reading them.",
  schema,
  readOnly: true,
  async execute(args, ctx) {
    const root = args.path ? requireAbsolute(args.path, "path") : ctx.workspace;
    const info = await stat(root).catch(() => null);
    if (!info) return fail(`Directory not found: ${root}`);
    if (!info.isDirectory()) return fail(`${root} is not a directory`);

    const matches = await fg(args.pattern, {
      cwd: root,
      absolute: true,
      dot: false,
      onlyFiles: false,
      followSymbolicLinks: false,
      deep: 12,
      ignore: ["**/node_modules/**", "**/.git/**", "**/dist/**", "**/build/**", "**/.mistgram/**", "**/.mythgram/**"],
    });
    if (!matches.length) return ok(`No paths match ${args.pattern} in ${root}`);
    const limited = matches.slice(0, 100);
    return ok(`${limited.join("\n")}${matches.length > 100 ? `\n[showing 100 of ${matches.length} matches]` : ""}`);
  },
});
