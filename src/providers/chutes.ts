import type { ProviderDef } from "./types.ts";

/** Chutes — OpenAI-compatible endpoint. */
export const chutes: ProviderDef = {
  id: "chutes",
  name: "Chutes",
  baseUrl: "https://llm.chutes.ai/v1",
  requiresKey: true,
  docsUrl: "https://docs.chutes.ai/",
  metaKey: "chutes",
};

export default chutes;
