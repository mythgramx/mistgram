import type { ProviderDef } from "./types.ts";

/** Mistral AI — OpenAI-compatible endpoint. */
export const mistral: ProviderDef = {
  id: "mistral",
  name: "Mistral AI",
  baseUrl: "https://api.mistral.ai/v1",
  requiresKey: true,
  docsUrl: "https://docs.mistral.ai/",
  metaKey: "mistral",
};

export default mistral;
