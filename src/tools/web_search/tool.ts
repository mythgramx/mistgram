import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { WEB_SEARCH_MAX_RESULTS, webSearch } from "../../search/index.ts";
import { errorMessage, hostOf, PROVIDER_LABELS, truncateWords } from "../../search/util.ts";

export const schema = z.object({
  query: z.string().describe("The search query."),
});

export const webSearchTool = defineTool({
  name: "web_search",
  description:
    "Search the web for up-to-date information, news, and general knowledge. Returns up to 15 results with titles, URLs, and descriptions.",
  schema,
  readOnly: true,
  async execute(args, ctx) {
    const query = args.query.trim();
    if (!query) return fail("query is required");

    try {
      const outcome = await webSearch(query, { signal: ctx.signal, limit: WEB_SEARCH_MAX_RESULTS });
      const provider = outcome.engine ?? PROVIDER_LABELS[outcome.provider];
      const lines: string[] = [];

      if (!outcome.results.length) {
        lines.push(`No web results for “${query}” (${provider}).`);
      } else {
        lines.push(`Web results for “${query}” (${outcome.results.length} results, ${provider}):`, "");
        outcome.results.forEach((result, index) => {
          lines.push(`${index + 1}. ${result.title || hostOf(result.url)} — ${result.url}`);
          if (result.description) lines.push(`   ${truncateWords(result.description, 30)}`);
        });
      }
      if (outcome.note) lines.push("", outcome.note);
      return ok(lines.join("\n"));
    } catch (err) {
      return fail(`web_search failed: ${errorMessage(err)}`);
    }
  },
});
