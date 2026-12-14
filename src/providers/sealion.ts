import type { ProviderDef } from "./types.ts";

/** SEA-LION — OpenAI-compatible endpoint. */
export const sealion: ProviderDef = {
  id: "sealion",
  name: "SEA-LION",
  baseUrl: "https://api.sea-lion.ai/v1",
  requiresKey: true,
  metaKey: null,
};

export default sealion;
