import { stat } from "node:fs/promises";
import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute } from "../../util/fs.ts";
import { attachFilesToSession, type AttachedFileRecord } from "../../attachments/index.ts";

export const schema = z.object({
  file_paths: z
    .array(z.string().min(1))
    .min(1)
    .describe("Absolute paths of the files to attach (for example, /home/user/project/report.pdf). Relative paths are rejected."),
});

export const attachFilesTool = defineTool({
  name: "attach_files",
  description:
    "Attach one or more files from their absolute paths to the user's conversation. The attached files are made available to the user for preview or download. Only real files are attached; nonexistent paths and non-file paths are reported and skipped.",
  schema,
  async execute(args, ctx) {
    if (!ctx.sessionId) return fail("Attach files is only available inside a chat session.");

    const valid: string[] = [];
    const skipped: string[] = [];
    for (const raw of args.file_paths) {
      try {
        const path = requireAbsolute(raw, "file_paths");
        const info = await stat(path).catch(() => null);
        if (!info?.isFile()) {
          skipped.push(`${raw} — not a file`);
          continue;
        }
        valid.push(path);
      } catch (err) {
        skipped.push(`${raw} — ${(err as Error).message}`);
      }
    }

    if (!valid.length) {
      return fail(`No files were attached.\n${skipped.map((line) => `- ${line}`).join("\n")}`);
    }

    let attached: AttachedFileRecord[];
    try {
      attached = await attachFilesToSession(ctx.sessionId, valid);
    } catch (err) {
      return fail(`Could not attach files: ${(err as Error).message}`);
    }

    ctx.emit?.({ type: "attached_files", toolCallId: ctx.toolCallId ?? "", files: attached });

    const lines = [
      `Attached ${attached.length} file${attached.length === 1 ? "" : "s"} to the conversation. The user can preview or download them.`,
      ...attached.map(
        (file) => `- attachment_id=${file.id} ${file.name} (${file.size} bytes) ${file.path}`,
      ),
    ];
    if (skipped.length) {
      lines.push("", "Skipped:", ...skipped.map((line) => `- ${line}`));
    }
    return ok(lines.join("\n"));
  },
});
