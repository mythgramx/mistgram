import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { getArtifact } from "../../artifacts/index.ts";

export const schema = z.object({
  artifact_id: z
    .string()
    .min(1)
    .describe("The unique identifier of the artifact to display to the user; use list_artifacts to get artifact IDs."),
});

export const showArtifactToUserTool = defineTool({
  name: "show_artifact_to_user",
  description:
    "Present a saved artifact to the user as an Open card at the end of the response. Use the artifact ID from list_artifacts or save_artifacts.",
  schema,
  async execute(args) {
    try {
      const artifact = await getArtifact(args.artifact_id.trim());
      return ok(
        `artifact_id=${artifact.id}\n` +
          `Showing “${artifact.title}” (${artifact.type}) to the user.\n` +
          `Description: ${artifact.description}\n` +
          `File: ${artifact.file}`,
      );
    } catch (err) {
      return fail(`Could not show artifact: ${(err as Error).message}`);
    }
  },
});
