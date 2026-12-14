import type { ProviderDef } from "./types.ts";

/** Airforce AI — OpenAI-compatible endpoint. */
export const airforce: ProviderDef = {
  id: "airforce",
  name: "Airforce AI",
  baseUrl: "https://api.airforce/v1",
  requiresKey: true,
  metaKey: null,
};

export default airforce;
