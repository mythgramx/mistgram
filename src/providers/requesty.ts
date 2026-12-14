import type { ProviderDef } from "./types.ts";

/** Requesty — OpenAI-compatible endpoint. */
export const requesty: ProviderDef = {
  id: "requesty",
  name: "Requesty",
  baseUrl: "https://router.requesty.ai/v1",
  requiresKey: true,
  docsUrl: "https://docs.requesty.ai/",
  metaKey: "requesty",
};

export default requesty;
