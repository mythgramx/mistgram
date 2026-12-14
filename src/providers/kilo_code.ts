import type { ProviderDef } from "./types.ts";

/** Kilo Code — OpenAI-compatible endpoint. */
export const kilo_code: ProviderDef = {
  id: "kilo_code",
  name: "Kilo Code",
  baseUrl: "https://api.kilo.ai/api/gateway",
  requiresKey: true,
  metaKey: "kilo",
};

export default kilo_code;
