import type { ProviderDef } from "./types.ts";

/** UnoRouter — OpenAI-compatible endpoint. */
export const unorouter: ProviderDef = {
  id: "unorouter",
  name: "UnoRouter",
  baseUrl: "https://api.unorouter.com/v1",
  requiresKey: true,
  metaKey: "unorouter",
};

export default unorouter;
