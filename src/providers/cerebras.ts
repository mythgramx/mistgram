import type { ProviderDef } from "./types.ts";

/** Cerebras — OpenAI-compatible endpoint. */
export const cerebras: ProviderDef = {
  id: "cerebras",
  name: "Cerebras",
  baseUrl: "https://api.cerebras.ai/v1",
  requiresKey: true,
  docsUrl: "https://inference-docs.cerebras.ai/",
  metaKey: "cerebras",
};

export default cerebras;
