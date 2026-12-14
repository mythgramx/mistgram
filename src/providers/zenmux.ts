import type { ProviderDef } from "./types.ts";

/** ZenMux — OpenAI-compatible endpoint. */
export const zenmux: ProviderDef = {
  id: "zenmux",
  name: "ZenMux",
  baseUrl: "https://zenmux.ai/api/v1",
  requiresKey: true,
  metaKey: "zenmux",
};

export default zenmux;
