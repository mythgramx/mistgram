import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { defineTool, ok } from "../types.ts";
import { requireAbsolute } from "../../util/fs.ts";

export const schema = z.object({
  file_path: z.string().describe("Absolute path of the file to create or overwrite."),
  content: z.string().describe("The full content to write to the file. Overwrites any existing file."),
});

export const fileWrite = defineTool({
  name: "file_write",
  description:
    "Create a new file or completely overwrite an existing file with the provided content. Parent directories are created automatically. Use this for creating files or fully rewriting them. file_path must be absolute.",
  schema,
  async execute(args) {
    const path = requireAbsolute(args.file_path, "file_path");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, args.content, "utf8");
    const bytes = Buffer.byteLength(args.content, "utf8");
    const lines = args.content === "" ? 0 : args.content.split("\n").length;
    return ok(`Wrote ${bytes} bytes (${lines} lines) to ${path}`);
  },
});
