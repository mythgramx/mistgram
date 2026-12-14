import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute, humanBytes } from "../../util/fs.ts";

export const schema = z.object({
  path: z.string().min(1).describe("Absolute directory path to list."),
});

export const fileList = defineTool({
  name: "file_list",
  description:
    "List the files and directories directly inside the given absolute directory. Use this to discover what files exist before reading or editing them.",
  schema,
  readOnly: true,
  async execute(args) {
    const path = requireAbsolute(args.path, "path");
    const info = await stat(path).catch(() => null);
    if (!info) return fail(`Directory not found: ${path}`);
    if (!info.isDirectory()) return fail(`${path} is not a directory. Use file_read to read files.`);

    const entries = await readdir(path, { withFileTypes: true });
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    const lines: string[] = [`[dir: ${path} | ${entries.length} entries]`];
    for (const entry of entries) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) {
        lines.push(`${entry.name}/  (directory)  ${full}`);
      } else if (entry.isFile()) {
        const size = await stat(full).then((s) => s.size).catch(() => 0);
        lines.push(`${entry.name}  ${humanBytes(size)}  ${full}`);
      } else {
        lines.push(`${entry.name}  (special)  ${full}`);
      }
    }
    return ok(lines.join("\n"));
  },
});
