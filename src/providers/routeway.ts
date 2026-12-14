import type { ProviderDef } from "./types.ts";

/** Routeway — OpenAI-compatible endpoint. */
export const routeway: ProviderDef = {
  id: "routeway",
  name: "Routeway",
  baseUrl: "https://api.routeway.ai/v1",
  requiresKey: true,
  metaKey: null,
};

export default routeway;
