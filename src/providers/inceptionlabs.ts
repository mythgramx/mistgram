import type { ProviderDef } from "./types.ts";

/** Inception Labs — OpenAI-compatible endpoint. */
export const inceptionlabs: ProviderDef = {
  id: "inceptionlabs",
  name: "Inception Labs",
  baseUrl: "https://api.inceptionlabs.ai/v1",
  requiresKey: true,
  docsUrl: "https://docs.inceptionlabs.ai/",
  metaKey: "inception",
};

export default inceptionlabs;
