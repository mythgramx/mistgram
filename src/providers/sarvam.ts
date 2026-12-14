import type { ProviderDef } from "./types.ts";

/** Sarvam AI — OpenAI-compatible endpoint. */
export const sarvam: ProviderDef = {
  id: "sarvam",
  name: "Sarvam AI",
  baseUrl: "https://api.sarvam.ai/v1",
  requiresKey: true,
  docsUrl: "https://docs.sarvam.ai/",
  metaKey: "sarvam",
};

export default sarvam;
