import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute } from "../../util/fs.ts";
import { organizeSlides } from "../../slides/index.ts";

export const schema = z.object({
  project_name: z.string().min(1).describe("Name of the slide project."),
  slides: z
    .array(
      z.object({
        html_file_path: z.string().min(1).describe("Absolute path to the HTML file containing the slide."),
        slide_number: z.number().int().describe("Slide number within the project."),
      }),
    )
    .min(1)
    .describe("Slides to organize into the project."),
});

export const organizeSlidesTool = defineTool({
  name: "organize_slides",
  description:
    "Organize one or more HTML slide files into a single slide project. Each slide needs its HTML file path and slide number.",
  schema,
  async execute(args) {
    try {
      const project = await organizeSlides({
        projectName: args.project_name,
        slides: args.slides.map((slide) => ({
          htmlFilePath: requireAbsolute(slide.html_file_path, "html_file_path"),
          slideNumber: slide.slide_number,
        })),
      });
      return ok(
        `project_id=${project.id}\n` +
          `Created slide project “${project.name}” with ${project.slides.length} slide${project.slides.length === 1 ? "" : "s"}.\n` +
          `Slides:\n${project.slides.map((slide) => `- slide ${slide.number}: id=${slide.id} file=${slide.file}`).join("\n")}\n` +
          `Use present_slides with project_ids=["${project.id}"] to show it to the user.`,
      );
    } catch (err) {
      return fail(`Could not organize slides: ${(err as Error).message}`);
    }
  },
});
