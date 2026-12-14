import type { ProviderDef } from "./types.ts";

/** Hugging Face — OpenAI-compatible endpoint. */
export const huggingface: ProviderDef = {
  id: "huggingface",
  name: "Hugging Face",
  baseUrl: "https://router.huggingface.co/v1",
  requiresKey: true,
  docsUrl: "https://huggingface.co/docs/inference-providers",
  metaKey: "huggingface",
};

export default huggingface;
