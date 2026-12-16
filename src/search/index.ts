import { bingImageSearch, bingWebSearch, fallbackNote } from "./bing.ts";
import { DuckDuckGoBlockedError, duckduckgoImageSearch, duckduckgoWebSearch } from "./duckduckgo.ts";
import { exaWebSearch } from "./exa.ts";
import { serpapiImageSearch, serpapiWebSearch } from "./serpapi.ts";
import { loadSearchSettings, type SearchKeys, type SearchProvider } from "./settings.ts";
import { tavilyImageSearch, tavilyWebSearch } from "./tavily.ts";
import type { ImageSearchOutcome, WebSearchOutcome } from "./types.ts";
import { errorMessage, PROVIDER_LABELS } from "./util.ts";

export const WEB_SEARCH_MAX_RESULTS = 15;
export const IMAGE_SEARCH_MAX_RESULTS = 30;

export interface SearchCallOptions {
  provider?: SearchProvider;
  keys?: SearchKeys;
  signal?: AbortSignal;
  limit?: number;
}

function missingKeyError(provider: SearchProvider): Error {
  return new Error(
    `${PROVIDER_LABELS[provider]} is selected but no API key is configured. Add one in Settings → Search, or switch to DuckDuckGo.`,
  );
}

/** One sentence for the fallback note: drop the trailing advice from an error message. */
function shortReason(err: unknown): string {
  if (err instanceof DuckDuckGoBlockedError) return err.reason;
  const text = errorMessage(err).split(/\s+(?:Add|Configure|Try again|Check the network)/)[0] ?? "";
  return text.replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim() || "the request failed";
}

/**
 * Keyless search: DuckDuckGo first, Bing when DuckDuckGo answers with a captcha or is unreachable.
 * Both engines are scraped, so the caller always learns which one answered.
 */
async function keylessWebSearch(query: string, limit: number, signal?: AbortSignal): Promise<WebSearchOutcome> {
  try {
    return { provider: "duckduckgo", engine: "DuckDuckGo", results: await duckduckgoWebSearch(query, limit, signal) };
  } catch (ddgError) {
    const reason = shortReason(ddgError);
    try {
      const results = await bingWebSearch(query, limit, signal);
      return { provider: "duckduckgo", engine: "Bing", results, note: fallbackNote("search", reason) };
    } catch (bingError) {
      throw new Error(
        `Web search failed on both keyless engines. DuckDuckGo: ${reason}. Bing: ${shortReason(bingError)}. ` +
          "Configure Tavily, Exa or SerpAPI in Settings → Search.",
        { cause: bingError },
      );
    }
  }
}

async function keylessImageSearch(query: string, limit: number, signal?: AbortSignal): Promise<ImageSearchOutcome> {
  try {
    return { provider: "duckduckgo", engine: "DuckDuckGo", results: await duckduckgoImageSearch(query, limit, signal) };
  } catch (ddgError) {
    const reason = shortReason(ddgError);
    try {
      const results = await bingImageSearch(query, limit, signal);
      return { provider: "duckduckgo", engine: "Bing", results, note: fallbackNote("image search", reason) };
    } catch (bingError) {
      throw new Error(
        `Image search failed on both keyless engines. DuckDuckGo: ${reason}. Bing: ${shortReason(bingError)}. ` +
          "Configure Tavily or SerpAPI in Settings → Search.",
        { cause: bingError },
      );
    }
  }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return max;
  return Math.min(Math.max(Math.trunc(value), min), max);
}

async function resolve(options: SearchCallOptions) {
  if (options.provider && options.keys) {
    return { provider: options.provider, keys: options.keys };
  }
  const settings = await loadSearchSettings();
  return {
    provider: options.provider ?? settings.provider,
    keys: options.keys ?? settings.keys,
  };
}

export async function webSearch(query: string, options: SearchCallOptions = {}): Promise<WebSearchOutcome> {
  const { provider, keys } = await resolve(options);
  const limit = clamp(options.limit ?? WEB_SEARCH_MAX_RESULTS, 1, WEB_SEARCH_MAX_RESULTS);

  if (provider === "duckduckgo") return keylessWebSearch(query, limit, options.signal);
  const key = keys[provider];
  if (!key) throw missingKeyError(provider);

  if (provider === "tavily") return { provider, results: await tavilyWebSearch(query, key, limit, options.signal) };
  if (provider === "exa") return { provider, results: await exaWebSearch(query, key, limit, options.signal) };
  return { provider, results: await serpapiWebSearch(query, key, limit, options.signal) };
}

export async function imageSearch(query: string, options: SearchCallOptions = {}): Promise<ImageSearchOutcome> {
  const { provider, keys } = await resolve(options);
  const limit = clamp(options.limit ?? IMAGE_SEARCH_MAX_RESULTS, 1, IMAGE_SEARCH_MAX_RESULTS);

  if (provider === "exa") {
    // Exa has no image search, so image queries always fall back to the keyless engines.
    const keyless = await keylessImageSearch(query, limit, options.signal);
    return {
      ...keyless,
      note: `Exa has no image search, so ${keyless.engine} handled this image query.${keyless.note ? ` ${keyless.note}` : ""}`,
    };
  }
  if (provider === "duckduckgo") return keylessImageSearch(query, limit, options.signal);

  const key = keys[provider];
  if (!key) throw missingKeyError(provider);
  if (provider === "tavily") return { provider, results: await tavilyImageSearch(query, key, limit, options.signal) };
  return { provider, results: await serpapiImageSearch(query, key, limit, options.signal) };
}

export { loadSearchSettings, searchConfigView } from "./settings.ts";
export type { ScrapeProvider, SearchConfigView, SearchProvider, SearchSettings } from "./settings.ts";
export type { ImageResult, WebResult } from "./types.ts";
export { searchGithubRepositories } from "./github.ts";
