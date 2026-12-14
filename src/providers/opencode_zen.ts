import type { ProviderDef } from "./types.ts";

/** OpenCode Zen — OpenAI-compatible endpoint. */
export const opencode_zen: ProviderDef = {
  id: "opencode_zen",
  name: "OpenCode Zen",
  baseUrl: "https://opencode.ai/zen/v1",
  requiresKey: true,
  metaKey: "opencode",
};

export default opencode_zen;
