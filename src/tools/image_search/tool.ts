import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { IMAGE_SEARCH_MAX_RESULTS, imageSearch } from "../../search/index.ts";
import { errorMessage, PROVIDER_LABELS } from "../../search/util.ts";

export const schema = z.object({
  query: z.string().min(1).describe("The search query used to find relevant images."),
});

export const imageSearchTool = defineTool({
  name: "image_search",
  description:
    "Search the web for images using a search query. Returns image results with direct live image URLs and source URLs.",
  schema,
  readOnly: true,
  async execute(args, ctx) {
    const query = args.query.trim();
    if (!query) return fail("query is required");

    try {
      const outcome = await imageSearch(query, { signal: ctx.signal, limit: IMAGE_SEARCH_MAX_RESULTS });
      const provider = outcome.engine ?? PROVIDER_LABELS[outcome.provider];
      const lines: string[] = [];

      if (!outcome.results.length) {
        lines.push(`No image results for “${query}” (${provider}).`);
      } else {
        lines.push(`Image results for “${query}” (${outcome.results.length} results, ${provider}):`, "");
        outcome.results.forEach((result, index) => {
          lines.push(`${index + 1}. ${result.name} — ${result.imageUrl}`);
          if (result.description) lines.push(`   ${result.description}`);
          if (result.sourceUrl) lines.push(`   page: ${result.sourceUrl}`);
        });
      }
      if (outcome.note) lines.push("", outcome.note);
      return ok(lines.join("\n"));
    } catch (err) {
      return fail(`image_search failed: ${errorMessage(err)}`);
    }
  },
});
