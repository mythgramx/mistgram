import { repo } from "../db/repo.ts";

export const SEARCH_PROVIDERS = ["duckduckgo", "tavily", "exa", "serpapi"] as const;
export type SearchProvider = (typeof SEARCH_PROVIDERS)[number];

export const SCRAPE_PROVIDERS = ["builtin", "firecrawl"] as const;
export type ScrapeProvider = (typeof SCRAPE_PROVIDERS)[number];

/** Settings row that stores each provider credential. */
export const SEARCH_KEY_SETTINGS = {
  tavily: "search_tavily_key",
  exa: "search_exa_key",
  serpapi: "search_serpapi_key",
  firecrawl: "scrape_firecrawl_key",
  github: "search_github_token",
} as const;

export type SearchKeyName = keyof typeof SEARCH_KEY_SETTINGS;

export const SEARCH_KEY_ENV: Record<SearchKeyName, string> = {
  tavily: "TAVILY_API_KEY",
  exa: "EXA_API_KEY",
  serpapi: "SERPAPI_API_KEY",
  firecrawl: "FIRECRAWL_API_KEY",
  github: "GITHUB_TOKEN",
};

export const DEFAULT_SEARCH_PROVIDER: SearchProvider = "duckduckgo";
export const DEFAULT_SCRAPE_PROVIDER: ScrapeProvider = "builtin";

/** Providers that cannot run without a key. DuckDuckGo is keyless. */
export const KEYED_SEARCH_PROVIDERS: SearchProvider[] = ["tavily", "exa", "serpapi"];

export interface SearchKeys {
  tavily: string | null;
  exa: string | null;
  serpapi: string | null;
  firecrawl: string | null;
  github: string | null;
}

export interface SearchSettings {
  provider: SearchProvider;
  scrapeProvider: ScrapeProvider;
  keys: SearchKeys;
}

export interface SearchKeyState {
  set: boolean;
  /** Masked stored key; null when the key comes from the environment. */
  preview: string | null;
  source: "stored" | "env" | null;
  /** Environment variable that supplies the key, when `source` is `env`. */
  envVar: string | null;
}

export interface SearchConfigView {
  provider: SearchProvider;
  scrapeProvider: ScrapeProvider;
  keys: Record<SearchKeyName, SearchKeyState>;
}

export function isSearchProvider(value: unknown): value is SearchProvider {
  return typeof value === "string" && (SEARCH_PROVIDERS as readonly string[]).includes(value);
}

export function isScrapeProvider(value: unknown): value is ScrapeProvider {
  return typeof value === "string" && (SCRAPE_PROVIDERS as readonly string[]).includes(value);
}

export function searchProviderRequiresKey(provider: SearchProvider): boolean {
  return KEYED_SEARCH_PROVIDERS.includes(provider);
}

/** `tvly-dev-1234567890` → `tvly…7890`, enough to recognise a saved key without exposing it. */
export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 8) return "••••";
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

async function readSetting(key: string): Promise<string | null> {
  try {
    const value = await repo.getSetting(key);
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

async function readStoredKeys(): Promise<Record<SearchKeyName, string | null>> {
  const [tavily, exa, serpapi, firecrawl, github] = await Promise.all([
    readSetting(SEARCH_KEY_SETTINGS.tavily),
    readSetting(SEARCH_KEY_SETTINGS.exa),
    readSetting(SEARCH_KEY_SETTINGS.serpapi),
    readSetting(SEARCH_KEY_SETTINGS.firecrawl),
    readSetting(SEARCH_KEY_SETTINGS.github),
  ]);
  return { tavily, exa, serpapi, firecrawl, github };
}

function envKey(name: SearchKeyName): string | null {
  const value = process.env[SEARCH_KEY_ENV[name]];
  return value && value.trim() ? value.trim() : null;
}

/**
 * Search configuration for the tools. Stored settings win; environment variables are a fallback so
 * headless and test runs work without touching the database.
 */
export async function loadSearchSettings(): Promise<SearchSettings> {
  const [storedProvider, storedScrapeProvider] = await Promise.all([
    readSetting("search_provider"),
    readSetting("scrape_provider"),
  ]);
  const stored = await readStoredKeys();
  return {
    provider: isSearchProvider(storedProvider) ? storedProvider : DEFAULT_SEARCH_PROVIDER,
    scrapeProvider: isScrapeProvider(storedScrapeProvider) ? storedScrapeProvider : DEFAULT_SCRAPE_PROVIDER,
    keys: {
      tavily: stored.tavily ?? envKey("tavily"),
      exa: stored.exa ?? envKey("exa"),
      serpapi: stored.serpapi ?? envKey("serpapi"),
      firecrawl: stored.firecrawl ?? envKey("firecrawl"),
      github: stored.github ?? envKey("github"),
    },
  };
}

function keyState(name: SearchKeyName, stored: string | null, fromEnv: string | null): SearchKeyState {
  if (stored) return { set: true, preview: maskSecret(stored), source: "stored", envVar: null };
  if (fromEnv) return { set: true, preview: null, source: "env", envVar: SEARCH_KEY_ENV[name] };
  return { set: false, preview: null, source: null, envVar: null };
}

/** Browser-facing view: which providers are configured, never the credentials themselves. */
export async function searchConfigView(): Promise<SearchConfigView> {
  const [storedProvider, storedScrapeProvider, stored] = await Promise.all([
    readSetting("search_provider"),
    readSetting("scrape_provider"),
    readStoredKeys(),
  ]);
  return {
    provider: isSearchProvider(storedProvider) ? storedProvider : DEFAULT_SEARCH_PROVIDER,
    scrapeProvider: isScrapeProvider(storedScrapeProvider) ? storedScrapeProvider : DEFAULT_SCRAPE_PROVIDER,
    keys: {
      tavily: keyState("tavily", stored.tavily, envKey("tavily")),
      exa: keyState("exa", stored.exa, envKey("exa")),
      serpapi: keyState("serpapi", stored.serpapi, envKey("serpapi")),
      firecrawl: keyState("firecrawl", stored.firecrawl, envKey("firecrawl")),
      github: keyState("github", stored.github, envKey("github")),
    },
  };
}
