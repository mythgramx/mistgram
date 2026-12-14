import type { ProviderDef } from "./types.ts";

/** Token Harbor — OpenAI-compatible endpoint. */
export const tokenharbor: ProviderDef = {
  id: "tokenharbor",
  name: "Token Harbor",
  baseUrl: "https://tokenharbor.ai/v1",
  requiresKey: true,
  metaKey: "tokenharbor",
};

export default tokenharbor;
