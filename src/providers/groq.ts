import type { ProviderDef } from "./types.ts";

/** Groq — OpenAI-compatible endpoint. */
export const groq: ProviderDef = {
  id: "groq",
  name: "Groq",
  baseUrl: "https://api.groq.com/openai/v1",
  requiresKey: true,
  docsUrl: "https://console.groq.com/docs",
  metaKey: "groq",
};

export default groq;
