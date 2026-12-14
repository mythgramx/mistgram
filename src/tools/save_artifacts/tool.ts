import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute } from "../../util/fs.ts";
import { ARTIFACT_TYPES, saveArtifactFromPath } from "../../artifacts/index.ts";

export const schema = z.object({
  artifact_file_path: z
    .string()
    .min(1)
    .describe("The absolute file system path of the artifact file to save."),
  title: z.string().min(1).describe("The title of the artifact."),
  description: z.string().min(1).describe("A brief description of the artifact and its contents."),
  type: z
    .enum(ARTIFACT_TYPES)
    .describe("The type of artifact being saved."),
});

export const saveArtifactsTool = defineTool({
  name: "save_artifacts",
  description:
    "Save an artifact using an absolute file path, its title, description, and artifact type. The file is copied into '.mistgram/artifacts/' and becomes a reusable artifact. Media files (images, video, audio) cannot be saved as artifacts.",
  schema,
  async execute(args) {
    try {
      const artifact = await saveArtifactFromPath({
        filePath: requireAbsolute(args.artifact_file_path, "artifact_file_path"),
        title: args.title,
        description: args.description,
        type: args.type,
      });
      return ok(
        `artifact_id=${artifact.id}\n` +
          `Saved artifact “${artifact.title}” (${artifact.type}) to ${artifact.file}\n` +
          `Use show_artifact_to_user with artifact_id=${artifact.id} to display it to the user.`,
      );
    } catch (err) {
      return fail(`Could not save artifact: ${(err as Error).message}`);
    }
  },
});
