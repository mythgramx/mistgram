import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute } from "../../util/fs.ts";
import { manageSlides } from "../../slides/index.ts";

export const schema = z.object({
  project_id: z.string().min(1).describe("Unique ID of the slide project to manage."),
  action: z
    .enum([
      "delete_slide",
      "replace_slide",
      "change_slide_position",
      "rename_slide_project",
      "delete_slide_project",
    ])
    .describe("Operation to perform on the slide project."),
  slide_number: z
    .number()
    .int()
    .optional()
    .describe("Current slide number; required for delete_slide, replace_slide, and change_slide_position."),
  html_file_path: z
    .string()
    .optional()
    .describe("Absolute path to the replacement HTML slide file; required for replace_slide."),
  new_position: z
    .number()
    .int()
    .optional()
    .describe("Desired slide position; required for change_slide_position."),
  new_project_name: z
    .string()
    .optional()
    .describe("New project name; required for rename_slide_project."),
});

export const manageSlidesTool = defineTool({
  name: "manage_slides",
  description:
    "Manage an existing slide project by deleting or replacing a slide, changing slide order, renaming the project, or deleting the project. Supply parameters required by the selected action.",
  schema,
  async execute(args) {
    try {
      if (args.action !== "delete_slide_project" && args.action !== "rename_slide_project" && args.slide_number === undefined) {
        return fail(`slide_number is required for ${args.action}.`);
      }
      if (args.action === "replace_slide" && !args.html_file_path) {
        return fail("html_file_path is required for replace_slide.");
      }
      if (args.action === "change_slide_position" && args.new_position === undefined) {
        return fail("new_position is required for change_slide_position.");
      }
      if (args.action === "rename_slide_project" && !args.new_project_name) {
        return fail("new_project_name is required for rename_slide_project.");
      }
      const result = await manageSlides({
        projectId: args.project_id,
        action: args.action,
        slideNumber: args.slide_number,
        htmlFilePath: args.html_file_path ? requireAbsolute(args.html_file_path, "html_file_path") : undefined,
        newPosition: args.new_position,
        newProjectName: args.new_project_name,
      });
      const lines = [result.message];
      if (result.project) {
        lines.push(`project_id=${result.project.id}`);
        lines.push(`name=${result.project.name}`);
        lines.push(`slides=${result.project.slides.length}`);
        lines.push(
          `Slide order:\n${result.project.slides
            .map((slide) => `- slide ${slide.number}: id=${slide.id} file=${slide.file}`)
            .join("\n")}`,
        );
      }
      return ok(lines.join("\n"));
    } catch (err) {
      return fail(`Could not manage slides: ${(err as Error).message}`);
    }
  },
});
