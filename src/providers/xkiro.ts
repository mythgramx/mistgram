import type { ProviderDef } from "./types.ts";

/** xKiro AI — OpenAI-compatible endpoint. */
export const xkiro: ProviderDef = {
  id: "xkiro",
  name: "xKiro AI",
  baseUrl: "https://api.xkiro.com/v1",
  requiresKey: true,
  metaKey: null,
};

export default xkiro;
