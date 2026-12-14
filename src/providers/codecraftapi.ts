import type { ProviderDef } from "./types.ts";

/** CodeCraft API — OpenAI-compatible endpoint. */
export const codecraftapi: ProviderDef = {
  id: "codecraftapi",
  name: "CodeCraft API",
  baseUrl: "https://codecraftapi.com/v1",
  requiresKey: true,
  metaKey: null,
};

export default codecraftapi;
