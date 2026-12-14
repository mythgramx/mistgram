import type { ProviderDef } from "./types.ts";

/** Local Models (Ollama / LM Studio) — OpenAI-compatible endpoint. */
export const local: ProviderDef = {
  id: "local",
  name: "Local Models (Ollama / LM Studio)",
  baseUrl: "http://localhost:11434/v1",
  requiresKey: false,
  kind: "ollama",
  local: true,
  docsUrl: "https://docs.ollama.com/",
  description: "Runs models on your own machine. Ollama default: http://localhost:11434/v1 — LM Studio: http://localhost:1234/v1",
  metaKey: "ollama",
};

export default local;
