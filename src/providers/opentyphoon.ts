import type { ProviderDef } from "./types.ts";

/** OpenTyphoon — OpenAI-compatible endpoint. */
export const opentyphoon: ProviderDef = {
  id: "opentyphoon",
  name: "OpenTyphoon",
  baseUrl: "https://api.opentyphoon.ai/v1",
  requiresKey: true,
  docsUrl: "https://docs.opentyphoon.ai/",
  metaKey: null,
};

export default opentyphoon;
