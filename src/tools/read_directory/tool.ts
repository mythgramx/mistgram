import { stat } from "node:fs/promises";
import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute, humanBytes } from "../../util/fs.ts";
import { MAX_DIRECTORY_READ_LINES, readTextIfText, walkFiles } from "../shared.ts";

export const schema = z.object({
  directory_path: z.string().min(1).describe("Absolute path of the directory to read."),
  read_only_files: z
    .boolean()
    .optional()
    .describe("If true, read only files directly inside the directory and ignore subdirectories. Default: false (recursive)."),
});

export const readDirectory = defineTool({
  name: "read_directory",
  description:
    "Read all supported text files in a directory in a single call and return their complete contents with their paths. Set read_only_files=true to read only files directly inside the directory; otherwise all subdirectories are read recursively. VCS data, dependencies, build artifacts and binary files are skipped. If the combined content exceeds 50,000 lines the tool returns a structured error listing files and sizes instead of truncated content — read those files individually with file_read.",
  schema,
  readOnly: true,
  async execute(args) {
    const root = requireAbsolute(args.directory_path, "directory_path");
    const info = await stat(root).catch(() => null);
    if (!info) return fail(`Directory not found: ${root}`);
    if (!info.isDirectory()) return fail(`${root} is not a directory.`);

    const files = await walkFiles(root, { recursive: !args.read_only_files });
    if (!files.length) return ok(`[dir: ${root}] No readable text files found.`);

    const chunks: { path: string; content: string; lines: number }[] = [];
    let totalLines = 0;
    for (const file of files) {
      const content = await readTextIfText(file.path);
      if (content === null) continue;
      const lines = content === "" ? 0 : content.split("\n").length;
      totalLines += lines;
      chunks.push({ path: file.path, content, lines });
      if (totalLines > MAX_DIRECTORY_READ_LINES) break;
    }

    if (totalLines > MAX_DIRECTORY_READ_LINES) {
      const listing = files.map((f) => `- ${f.path} (${humanBytes(f.size)})`).join("\n");
      return fail(
        `Structured error: the combined content of ${root} exceeds ${MAX_DIRECTORY_READ_LINES.toLocaleString()} lines (${totalLines.toLocaleString()} lines found). Nothing was returned to avoid partial content. Read the files you need individually with file_read, or narrow the directory.\n\nFiles found:\n${listing}`,
      );
    }

    const body = chunks.map((c) => `=== ${c.path} (${c.lines} lines) ===\n${c.content}`).join("\n\n");
    return ok(`[dir: ${root} | ${chunks.length} files | ${totalLines} lines]\n\n${body}`);
  },
});
