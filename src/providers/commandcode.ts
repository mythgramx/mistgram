import type { ProviderDef } from "./types.ts";

/** Command Code — OpenAI-compatible endpoint. */
export const commandcode: ProviderDef = {
  id: "commandcode",
  name: "Command Code",
  baseUrl: "https://api.commandcode.ai/provider/v1",
  requiresKey: true,
  metaKey: "commandcode",
};

export default commandcode;
