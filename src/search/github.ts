import { fetchText } from "./util.ts";

export const GITHUB_SEARCH_MAX_RESULTS = 30;

export interface GithubRepository {
  fullName: string;
  url: string;
  description: string;
  stars: number;
  forks: number;
  language: string;
  license: string;
  updatedAt: string;
  archived: boolean;
  topics: string[];
}

export interface GithubSearchResult {
  total: number;
  repositories: GithubRepository[];
}

interface GithubItem {
  full_name?: string;
  html_url?: string;
  description?: string | null;
  stargazers_count?: number;
  forks_count?: number;
  language?: string | null;
  license?: { spdx_id?: string | null; name?: string | null } | null;
  updated_at?: string;
  archived?: boolean;
  topics?: string[];
}

interface GithubResponse {
  total_count?: number;
  items?: GithubItem[];
  message?: string;
}

function githubApi(): string {
  return (process.env.MISTGRAM_GITHUB_API_URL ?? "https://api.github.com").replace(/\/+$/, "");
}

/** Repository search runs against the GitHub REST API directly; a token is optional but raises the rate limit. */
export async function searchGithubRepositories(
  query: string,
  options: { token?: string | null; limit?: number; signal?: AbortSignal } = {},
): Promise<GithubSearchResult> {
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? GITHUB_SEARCH_MAX_RESULTS), 1), GITHUB_SEARCH_MAX_RESULTS);
  const url = `${githubApi()}/search/repositories?q=${encodeURIComponent(query)}&per_page=${limit}&order=desc`;

  const response = await fetchText(url, {
    signal: options.signal,
    timeoutMs: 60_000,
    headers: {
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
  });

  let parsed: GithubResponse;
  try {
    parsed = JSON.parse(response.text || "{}") as GithubResponse;
  } catch {
    throw new Error(`GitHub returned an unexpected response (${response.status}).`);
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `GitHub rejected the search (${response.status}): ${parsed.message ?? "rate limit or invalid token"}. Add a GitHub token in Settings → Search for a higher rate limit.`,
      );
    }
    throw new Error(`GitHub search failed (${response.status}): ${parsed.message ?? "unknown error"}`);
  }

  const repositories: GithubRepository[] = [];
  for (const item of parsed.items ?? []) {
    if (repositories.length >= limit) break;
    const fullName = String(item.full_name ?? "").trim();
    const htmlUrl = String(item.html_url ?? "").trim();
    if (!fullName || !htmlUrl) continue;
    const license = item.license?.spdx_id && item.license.spdx_id !== "NOASSERTION" ? item.license.spdx_id : "";
    repositories.push({
      fullName,
      url: htmlUrl,
      description: String(item.description ?? "").trim(),
      stars: Number(item.stargazers_count ?? 0),
      forks: Number(item.forks_count ?? 0),
      language: String(item.language ?? "").trim(),
      license,
      updatedAt: String(item.updated_at ?? ""),
      archived: item.archived === true,
      topics: Array.isArray(item.topics) ? item.topics.map((topic) => String(topic)) : [],
    });
  }

  return { total: Number(parsed.total_count ?? repositories.length), repositories };
}
