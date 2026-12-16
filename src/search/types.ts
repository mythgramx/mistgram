import type { SearchProvider } from "./settings.ts";

/** One web search result. */
export interface WebResult {
  title: string;
  url: string;
  description: string;
}

/** One image result: a direct image URL plus the page it came from when the provider knows it. */
export interface ImageResult {
  /** Site name shown to the model, for example `unsplash.com`. */
  name: string;
  imageUrl: string;
  sourceUrl: string | null;
  description: string;
}

export interface WebSearchOutcome {
  provider: SearchProvider;
  results: WebResult[];
  /** Engine that answered when it differs from the provider label, for example `Bing`. */
  engine?: string;
  /** Set when the configured provider could not be used and a fallback ran instead. */
  note?: string;
}

export interface ImageSearchOutcome {
  provider: SearchProvider;
  results: ImageResult[];
  engine?: string;
  note?: string;
}
