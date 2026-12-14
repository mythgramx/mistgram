import type { ProviderDef } from "./types.ts";

/** SambaNova — OpenAI-compatible endpoint. */
export const sambanova: ProviderDef = {
  id: "sambanova",
  name: "SambaNova",
  baseUrl: "https://api.sambanova.ai/v1",
  requiresKey: true,
  docsUrl: "https://docs.sambanova.ai/",
  metaKey: "sambanova",
};

export default sambanova;
