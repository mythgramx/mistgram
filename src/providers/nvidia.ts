import type { ProviderDef } from "./types.ts";

/** NVIDIA NIM — OpenAI-compatible endpoint. */
export const nvidia: ProviderDef = {
  id: "nvidia",
  name: "NVIDIA NIM",
  baseUrl: "https://integrate.api.nvidia.com/v1",
  requiresKey: true,
  docsUrl: "https://docs.nvidia.com/nim/",
  metaKey: "nvidia",
};

export default nvidia;
