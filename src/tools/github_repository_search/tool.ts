import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { loadSearchSettings } from "../../search/settings.ts";
import { GITHUB_SEARCH_MAX_RESULTS, searchGithubRepositories } from "../../search/github.ts";
import { errorMessage, formatCount, truncateWords } from "../../search/util.ts";

export const schema = z.object({
  query: z.string().min(1).describe("The query to search."),
});

export const githubRepositorySearchTool = defineTool({
  name: "github_repository_search",
  description:
    "Search GitHub for repositories matching a query. Returns relevant repositories based on keywords, project names, programming languages, or topics.",
  schema,
  readOnly: true,
  async execute(args, ctx) {
    const query = args.query.trim();
    if (!query) return fail("query is required");

    try {
      const settings = await loadSearchSettings();
      const { repositories, total } = await searchGithubRepositories(query, {
        token: settings.keys.github,
        limit: GITHUB_SEARCH_MAX_RESULTS,
        signal: ctx.signal,
      });

      if (!repositories.length) return ok(`No GitHub repositories matched “${query}”.`);

      const lines = [
        `GitHub repositories for “${query}” (${repositories.length} of ${total.toLocaleString("en-US")}, best match first):`,
        "",
      ];
      repositories.forEach((repo, index) => {
        lines.push(`${index + 1}. ${repo.fullName} — ${repo.url}`);
        if (repo.description) lines.push(`   ${truncateWords(repo.description, 30)}`);
        const meta = [`stars ${formatCount(repo.stars)}`, `forks ${formatCount(repo.forks)}`];
        if (repo.language) meta.push(repo.language);
        if (repo.license) meta.push(repo.license);
        if (repo.archived) meta.push("archived");
        if (repo.updatedAt) meta.push(`updated ${repo.updatedAt.slice(0, 10)}`);
        lines.push(`   ${meta.join(" · ")}`);
      });
      return ok(lines.join("\n"));
    } catch (err) {
      return fail(`github_repository_search failed: ${errorMessage(err)}`);
    }
  },
});
