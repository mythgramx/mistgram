import type { MessageView } from "./types.ts";

export interface SessionAssetIds {
  artifactIds: string[];
  slideProjectIds: string[];
  designIds: string[];
}

function outputId(output: string | undefined, key: string): string | null {
  if (!output) return null;
  return new RegExp(`${key}=([a-z0-9]+)`).exec(output)?.[1] ?? null;
}

/**
 * Assets created by this chat's agent calls. IDs are read from tool output because
 * the asset registries are global and do not store the originating session.
 */
export function sessionAssetIds(messages: MessageView[]): SessionAssetIds {
  const artifactIds = new Set<string>();
  const slideProjectIds = new Set<string>();
  const designIds = new Set<string>();

  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (call.status !== "done") continue;
      if (call.name === "save_artifacts") {
        const id = outputId(call.output, "artifact_id");
        if (id) artifactIds.add(id);
      } else if (call.name === "organize_slides") {
        const id = outputId(call.output, "project_id");
        if (id) slideProjectIds.add(id);
      } else if (call.name === "present_design") {
        const id = outputId(call.output, "design_id");
        if (id) designIds.add(id);
      }
    }
  }

  return {
    artifactIds: [...artifactIds],
    slideProjectIds: [...slideProjectIds],
    designIds: [...designIds],
  };
}
