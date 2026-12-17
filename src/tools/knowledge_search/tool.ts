import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { formatSearchHits } from "../../util/localSearch.ts";
import { searchKnowledge } from "../../knowledge/index.ts";

export const schema = z.object({
  query: z.string().describe("The search query."),
});

export const knowledgeSearchTool = defineTool({
  name: "knowledge_search",
  description:
    "Search the persistent knowledge base using a natural-language query. Returns matching absolute file paths with line numbers and content; read a path with file_read to load the surrounding context.",
  schema,
  readOnly: true,
  async execute(args) {
    const query = args.query.trim();
    if (!query) return fail("query is required");
    try {
      const { hits, files } = await searchKnowledge(query);
      return ok(formatSearchHits("Knowledge", query, hits, files));
    } catch (err) {
      return fail(`knowledge_search failed: ${(err as Error).message}`);
    }
  },
});
