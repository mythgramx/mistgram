import type { ProviderDef } from "./types.ts";

/** Fireworks AI — OpenAI-compatible endpoint. */
export const fireworks: ProviderDef = {
  id: "fireworks",
  name: "Fireworks AI",
  baseUrl: "https://api.fireworks.ai/inference/v1",
  requiresKey: true,
  docsUrl: "https://docs.fireworks.ai/",
  metaKey: "fireworks-ai",
};

export default fireworks;
