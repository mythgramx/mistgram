import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { listSkills } from "../../skills/index.ts";

export const schema = z.object({});

export const listSkillsTool = defineTool({
  name: "list_skills",
  description: "Return available skills with metadata. Use this before reading any skill.",
  schema,
  readOnly: true,
  async execute() {
    try {
      const skills = await listSkills();
      if (!skills.length) {
        return ok(
          "No skills are available. Create a reusable skill by writing a directory with SKILL.md, then call create_skill with its name, description and absolute source_path.",
        );
      }
      const body = skills
        .map(
          (skill, index) =>
            `${index + 1}. ${skill.name}\n   Description: ${skill.description || "(no description)"}\n   SKILL.md: ${skill.path}`,
        )
        .join("\n\n");
      return ok(`Available skills (${skills.length}):\n\n${body}\n\nRead a skill with file_read using its SKILL.md path.`);
    } catch (err) {
      return fail(`Could not list skills: ${(err as Error).message}`);
    }
  },
});
