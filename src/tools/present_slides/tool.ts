import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { getSlideProject } from "../../slides/index.ts";

export const schema = z.object({
  project_ids: z
    .array(z.string().min(1).describe("Unique ID of a slide project."))
    .min(1)
    .describe("IDs of the slide projects to present."),
});

export const presentSlidesTool = defineTool({
  name: "present_slides",
  description: "Present previews of one or more slide projects to the user.",
  schema,
  async execute(args) {
    try {
      const unique = [...new Set(args.project_ids.map((id) => id.trim()))];
      const projects = [];
      for (const id of unique) projects.push(await getSlideProject(id));
      return ok(
        `project_ids=${projects.map((project) => project.id).join(",")}\n` +
          `Presenting ${projects.length} slide project${projects.length === 1 ? "" : "s"}:\n` +
          projects
            .map(
              (project) =>
                `- ${project.name} (project_id=${project.id}, ${project.slides.length} slides)`,
            )
            .join("\n"),
      );
    } catch (err) {
      return fail(`Could not present slides: ${(err as Error).message}`);
    }
  },
});
