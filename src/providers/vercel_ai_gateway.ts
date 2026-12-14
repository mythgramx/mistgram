import type { ProviderDef } from "./types.ts";

/** Vercel AI Gateway — OpenAI-compatible endpoint. */
export const vercel_ai_gateway: ProviderDef = {
  id: "vercel_ai_gateway",
  name: "Vercel AI Gateway",
  baseUrl: "https://ai-gateway.vercel.sh/v1",
  requiresKey: true,
  docsUrl: "https://vercel.com/docs/ai-gateway",
  metaKey: "vercel",
};

export default vercel_ai_gateway;
