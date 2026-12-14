import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute } from "../../util/fs.ts";

export const schema = z.object({
  file_path: z.string().describe("Absolute path of the file to edit."),
  old_string: z.string().describe("Exact text to find and remove, including indentation and newlines. Its whole lines are deleted."),
  new_string: z.string().describe("Replacement text. Use an empty string to delete the matched block entirely."),
  replace_all: z.boolean().optional().describe("Replace every occurrence instead of requiring a unique match. Default: false."),
});

export const strReplace = defineTool({
  name: "str_replace",
  description:
    "Perform an exact string replacement inside a file. old_string must match the file content exactly (including indentation and newlines). The matched text — and its full lines — is removed and replaced by new_string. Fails if old_string is not found, or is not unique unless replace_all=true.",
  schema,
  async execute(args) {
    const path = requireAbsolute(args.file_path, "file_path");
    const original = await readFile(path, "utf8").catch(() => null);
    if (original === null) return fail(`File not found: ${path}`);
    if (args.old_string === args.new_string) return fail("old_string and new_string are identical; nothing to do.");
    if (args.old_string === "") return fail("old_string must not be empty.");

    let text = original;
    let count = 0;
    let idx = 0;
    while ((idx = text.indexOf(args.old_string, idx)) !== -1) {
      count++;
      idx += args.old_string.length;
    }

    if (count === 0) {
      const lines = original.split("\n");
      const needle = args.old_string.split("\n")[0].trim().slice(0, 60);
      const near = lines
        .map((l, i) => ({ l, i }))
        .filter((x) => needle && x.l.includes(needle.slice(0, 20)))
        .slice(0, 3)
        .map((x) => `  line ${x.i + 1}: ${x.l.trim().slice(0, 120)}`);
      return fail(
        `old_string was not found in ${path}. It must match exactly, including whitespace and newlines.${near.length ? `\nClosest lines:\n${near.join("\n")}` : ""}\nRead the file with file_read to copy the exact text.`,
      );
    }
    if (count > 1 && !args.replace_all) {
      return fail(
        `old_string appears ${count} times in ${path}. Add more surrounding context to make it unique, or set replace_all=true.`,
      );
    }

    if (args.replace_all) text = text.split(args.old_string).join(args.new_string);
    else text = text.replace(args.old_string, args.new_string);

    await writeFile(path, text, "utf8");
    const delta = text.length - original.length;
    return ok(
      `Replaced ${count} occurrence${count > 1 ? "s" : ""} in ${path} (${delta >= 0 ? "+" : ""}${delta} chars). File is now ${text.split("\n").length} lines.`,
    );
  },
});
