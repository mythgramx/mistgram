import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { listArtifacts } from "../../artifacts/index.ts";

export const schema = z.object({});

export const listArtifactsTool = defineTool({
  name: "list_artifacts",
  description:
    "List all available artifacts and return their relevant metadata, such as artifact IDs, and file paths.",
  schema,
  readOnly: true,
  async execute() {
    try {
      const artifacts = await listArtifacts();
      if (!artifacts.length) {
        return ok("No artifacts saved yet. Use save_artifacts to save one.");
      }
      const rows = artifacts.map((artifact) =>
        [
          `artifact_id: ${artifact.id}`,
          `title: ${artifact.title}`,
          `type: ${artifact.type}`,
          `description: ${artifact.description}`,
          `file: ${artifact.file}`,
          `updated: ${new Date(artifact.updatedAt).toISOString()}`,
        ].join("\n"),
      );
      return ok(`${artifacts.length} artifact${artifacts.length === 1 ? "" : "s"}:\n\n${rows.join("\n\n")}`);
    } catch (err) {
      return fail(`Could not list artifacts: ${(err as Error).message}`);
    }
  },
});
