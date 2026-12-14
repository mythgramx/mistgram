import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute } from "../../util/fs.ts";
import { saveDesignFromPath } from "../../designs/index.ts";

export const schema = z.object({
  html_file_path: z
    .string()
    .min(1)
    .describe("Absolute path to the HTML design file that should be presented to the user."),
});

export const presentDesignTool = defineTool({
  name: "present_design",
  description:
    "Present a design to the user by rendering the given HTML file. Use this tool whenever you need to show a design, UI mockup, or visual layout to the user.",
  schema,
  async execute(args) {
    try {
      const design = await saveDesignFromPath({
        filePath: requireAbsolute(args.html_file_path, "html_file_path"),
      });
      return ok(
        `design_id=${design.id}\n` +
          `Presenting design “${design.name}” to the user.\n` +
          `Stored copy: ${design.file}`,
      );
    } catch (err) {
      return fail(`Could not present design: ${(err as Error).message}`);
    }
  },
});
