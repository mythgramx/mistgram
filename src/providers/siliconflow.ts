import type { ProviderDef } from "./types.ts";

/** SiliconFlow — OpenAI-compatible endpoint. */
export const siliconflow: ProviderDef = {
  id: "siliconflow",
  name: "SiliconFlow",
  baseUrl: "https://api.siliconflow.com/v1",
  requiresKey: true,
  docsUrl: "https://docs.siliconflow.com/",
  metaKey: "siliconflow",
};

export default siliconflow;
