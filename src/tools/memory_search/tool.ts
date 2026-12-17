import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { formatSearchHits } from "../../util/localSearch.ts";
import { loadMemorySettings, searchMemory } from "../../memory/index.ts";

export const schema = z.object({
  query: z.string().describe("The search query."),
});

export const memorySearchTool = defineTool({
  name: "memory_search",
  description:
    "Search persistent memory using a natural-language query. Returns matching absolute file paths with line numbers and content; read a path with file_read to load the surrounding context.",
  schema,
  readOnly: true,
  async execute(args) {
    const query = args.query.trim();
    if (!query) return fail("query is required");
    const settings = await loadMemorySettings().catch(() => ({ enabled: true, subagents: false }));
    if (!settings.enabled) {
      return fail("Memory is turned off. Enable it in Settings → Memory before searching persistent memory.");
    }
    try {
      const { hits, files } = await searchMemory(query);
      return ok(formatSearchHits("Memory", query, hits, files));
    } catch (err) {
      return fail(`memory_search failed: ${(err as Error).message}`);
    }
  },
});
