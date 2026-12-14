import { readFile, stat } from "node:fs/promises";
import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute, humanBytes } from "../../util/fs.ts";
import { MAX_FILE_READ_LINES, MAX_LINE_CHARS } from "../shared.ts";

export const schema = z.object({
  file_path: z.string().min(1).describe("The absolute path to the file to read."),
  limit: z.number().int().min(1).optional().describe("Number of lines to read. Defaults to 4000, maximum 4000."),
  offset: z.number().int().min(1).optional().describe("1-based line number to start reading from. Defaults to 1."),
  return_line_number: z
    .boolean()
    .optional()
    .describe("Prefix each returned line with its line number in `cat -n` style. Default: false."),
});

export const fileRead = defineTool({
  name: "file_read",
  description:
    "Read the content of a file from the local filesystem. file_path must be absolute. Reads up to 4000 lines with optional offset/limit (1-based). Lines longer than 4000 characters are truncated. Returns raw content without line numbers unless return_line_number=true. The header always reports the returned line range and the total line count.",
  schema,
  readOnly: true,
  async execute(args) {
    const path = requireAbsolute(args.file_path, "file_path");
    const info = await stat(path).catch(() => null);
    if (!info) return fail(`File not found: ${path}`);
    if (info.isDirectory()) return fail(`${path} is a directory. Use file_list or read_directory instead.`);

    const buf = await readFile(path);
    const text = buf.toString("utf8");
    const allLines = text.split("\n");
    if (allLines.length && allLines[allLines.length - 1] === "" && text.endsWith("\n")) allLines.pop();

    const total = allLines.length;
    const start = Math.min(args.offset ?? 1, Math.max(total, 1));
    const limit = Math.min(args.limit ?? MAX_FILE_READ_LINES, MAX_FILE_READ_LINES);
    const slice = allLines.slice(start - 1, start - 1 + limit);
    const truncatedLines = slice.filter((l) => l.length > MAX_LINE_CHARS).length;
    const body = slice
      .map((line, i) => {
        const clipped = line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}… [line truncated]` : line;
        return args.return_line_number ? `${String(start + i).padStart(6)}  ${clipped}` : clipped;
      })
      .join("\n");

    const last = slice.length ? start + slice.length - 1 : start;
    const header = `[file: ${path} | first_line=${slice.length ? start : 0} last_line=${last} total_lines=${total} size=${humanBytes(info.size)}${truncatedLines ? ` | ${truncatedLines} long line(s) truncated` : ""}]`;
    return ok(`${header}\n${body}`);
  },
});
