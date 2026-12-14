import type { ProviderDef } from "./types.ts";

/** Blue Claw — OpenAI-compatible endpoint. */
export const blueclaw: ProviderDef = {
  id: "blueclaw",
  name: "Blue Claw",
  baseUrl: "https://openai.blueclaw.network/v1",
  requiresKey: true,
  metaKey: "blueclaw",
};

export default blueclaw;
