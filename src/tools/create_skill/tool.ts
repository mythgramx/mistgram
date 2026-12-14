import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute } from "../../util/fs.ts";
import { createSkillFromSource } from "../../skills/index.ts";

export const schema = z.object({
  name: z
    .string()
    .min(1)
    .max(70)
    .regex(
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      "Skill name must use lowercase letters, numbers and single hyphens.",
    )
    .describe(
      "Skill identifier: lowercase alphanumeric segments separated by single hyphens; maximum 70 characters.",
    ),
  description: z
    .string()
    .min(1)
    .max(300)
    .describe("Concise description of what the skill does and when it should be used."),
  source_path: z
    .string()
    .min(1)
    .describe("Absolute path to the directory containing SKILL.md and any skill reference files."),
});

export const createSkillTool = defineTool({
  name: "create_skill",
  description:
    "Create and persist a custom skill by reading the completed skill directory at source_path and storing its files under the supplied skill name.",
  schema,
  async execute(args) {
    try {
      const skill = await createSkillFromSource({
        name: args.name,
        description: args.description,
        sourcePath: requireAbsolute(args.source_path, "source_path"),
      });
      return ok(
        `Saved skill “${skill.name}” to ${skill.directory}\n` +
          `- SKILL.md: ${skill.path}\n` +
          `- Description: ${skill.description}\n` +
          `The skill is registered in .mistgram/skills/skills.json. Use list_skills to see it.`,
      );
    } catch (err) {
      return fail(`Could not create skill: ${(err as Error).message}`);
    }
  },
});
