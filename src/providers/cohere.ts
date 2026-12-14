import type { ProviderDef } from "./types.ts";

/** Cohere — OpenAI-compatible endpoint. */
export const cohere: ProviderDef = {
  id: "cohere",
  name: "Cohere",
  baseUrl: "https://api.cohere.ai/compatibility/v1",
  requiresKey: true,
  docsUrl: "https://docs.cohere.com/docs/compatibility-api",
  metaKey: "cohere",
  fallbackModels: ["command-a-03-2025","command-r-plus-08-2024","command-r-08-2024"].map((id) => ({ id })),
};

export default cohere;
