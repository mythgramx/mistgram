import type { ProviderDef } from "./types.ts";

/** Z.ai (Zhipu AI) — OpenAI-compatible endpoint. */
export const z_ai: ProviderDef = {
  id: "z_ai",
  name: "Z.ai (Zhipu AI)",
  baseUrl: "https://open.bigmodel.cn/api/paas/v4",
  requiresKey: true,
  docsUrl: "https://docs.z.ai/",
  metaKey: "zai",
};

export default z_ai;
