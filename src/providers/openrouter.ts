import type { ProviderDef } from "./types.ts";

/** OpenRouter — OpenAI-compatible endpoint. */
export const openrouter: ProviderDef = {
  id: "openrouter",
  name: "OpenRouter",
  baseUrl: "https://openrouter.ai/api/v1",
  requiresKey: true,
  docsUrl: "https://openrouter.ai/docs",
  headers: {"HTTP-Referer":"https://mistgram.local","X-Title":"Mistgram"},
  metaKey: "openrouter",
};

export default openrouter;
