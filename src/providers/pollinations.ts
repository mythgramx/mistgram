import type { ProviderDef } from "./types.ts";

/** Pollinations AI — OpenAI-compatible endpoint. */
export const pollinations: ProviderDef = {
  id: "pollinations",
  name: "Pollinations AI",
  baseUrl: "https://gen.pollinations.ai/v1",
  requiresKey: false,
  docsUrl: "https://github.com/pollinations/pollinations",
  metaKey: null,
};

export default pollinations;
