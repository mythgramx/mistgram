import type { ProviderDef } from "./types.ts";

/** APInex — OpenAI-compatible endpoint. */
export const apinex: ProviderDef = {
  id: "apinex",
  name: "APInex",
  baseUrl: "https://api.apinex.bond/v1",
  requiresKey: true,
  metaKey: null,
};

export default apinex;
