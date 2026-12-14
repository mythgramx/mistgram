import type { ProviderDef } from "./types.ts";

/** Ollama Cloud — OpenAI-compatible endpoint. */
export const ollama_cloud: ProviderDef = {
  id: "ollama_cloud",
  name: "Ollama Cloud",
  baseUrl: "https://ollama.com/api/v1",
  requiresKey: true,
  kind: "ollama",
  docsUrl: "https://docs.ollama.com/cloud",
  metaKey: "ollama-cloud",
  // Ollama's cloud API exposes tags at {apiRoot}/api/tags where {apiRoot} is the base without /v1.
  modelsUrl: (base) => `${base.replace(/\/v1$/, "")}/api/tags`,
};

export default ollama_cloud;
