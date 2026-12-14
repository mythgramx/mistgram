import type { ProviderDef } from "./types.ts";

/** OpenAdapter — OpenAI-compatible endpoint. */
export const openadapter: ProviderDef = {
  id: "openadapter",
  name: "OpenAdapter",
  baseUrl: "https://api.openadapter.in/v1",
  requiresKey: true,
  metaKey: null,
};

export default openadapter;
