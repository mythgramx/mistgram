import type { ProviderDef } from "./types.ts";

/** DeepSeek — OpenAI-compatible endpoint. */
export const deepseek: ProviderDef = {
  id: "deepseek",
  name: "DeepSeek",
  baseUrl: "https://api.deepseek.com/v1",
  requiresKey: true,
  docsUrl: "https://api-docs.deepseek.com/",
  metaKey: "deepseek",
};

export default deepseek;
