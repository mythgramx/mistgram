import type { ProviderDef } from "./types.ts";

/** Cline — OpenAI-compatible endpoint. */
export const cline: ProviderDef = {
  id: "cline",
  name: "Cline",
  baseUrl: "https://api.cline.bot/api/v1",
  requiresKey: true,
  metaKey: null,
};

export default cline;
