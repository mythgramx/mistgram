import type { ProviderDef } from "./types.ts";

/** AIHubMix — OpenAI-compatible endpoint. */
export const aihubmix: ProviderDef = {
  id: "aihubmix",
  name: "AIHubMix",
  baseUrl: "https://api.aihubmix.com/v1",
  requiresKey: true,
  docsUrl: "https://docs.aihubmix.com/",
  metaKey: "aihubmix",
};

export default aihubmix;
