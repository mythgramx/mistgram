import type { ImageResult, WebResult } from "./types.ts";
import { cleanText, fetchText, hostOf } from "./util.ts";

function serpapiEndpoint(): string {
  return process.env.MISTGRAM_SERPAPI_URL ?? "https://serpapi.com/search.json";
}

interface SerpapiOrganic {
  title?: string;
  link?: string;
  snippet?: string;
}

interface SerpapiImage {
  title?: string;
  link?: string;
  original?: string;
  thumbnail?: string;
  source?: string;
}

interface SerpapiResponse {
  organic_results?: SerpapiOrganic[];
  images_results?: SerpapiImage[];
  error?: string;
}

async function callSerpapi(params: Record<string, string>, key: string, signal?: AbortSignal): Promise<SerpapiResponse> {
  const url = `${serpapiEndpoint()}?${new URLSearchParams({ ...params, api_key: key }).toString()}`;
  const response = await fetchText(url, {
    signal,
    timeoutMs: 60_000,
    headers: { accept: "application/json" },
  });

  let parsed: SerpapiResponse;
  try {
    parsed = JSON.parse(response.text || "{}") as SerpapiResponse;
  } catch {
    throw new Error(`SerpAPI returned an unexpected response (${response.status}).`);
  }
  if (!response.ok || parsed.error) {
    throw new Error(`SerpAPI rejected the request: ${parsed.error ?? `HTTP ${response.status}`}`);
  }
  return parsed;
}

export async function serpapiWebSearch(query: string, key: string, limit: number, signal?: AbortSignal): Promise<WebResult[]> {
  const body = await callSerpapi({ engine: "google", q: query, num: String(limit), hl: "en" }, key, signal);
  const results: WebResult[] = [];
  for (const item of body.organic_results ?? []) {
    if (results.length >= limit) break;
    const url = String(item.link ?? "").trim();
    if (!url) continue;
    results.push({
      title: cleanText(item.title ?? ""),
      url,
      description: cleanText(item.snippet ?? ""),
    });
  }
  return results;
}

export async function serpapiImageSearch(query: string, key: string, limit: number, signal?: AbortSignal): Promise<ImageResult[]> {
  const body = await callSerpapi({ engine: "google_images", q: query, num: String(limit), hl: "en" }, key, signal);
  const results: ImageResult[] = [];
  for (const item of body.images_results ?? []) {
    if (results.length >= limit) break;
    const imageUrl = String(item.original ?? item.thumbnail ?? "").trim();
    if (!imageUrl) continue;
    const sourceUrl = String(item.link ?? "").trim() || null;
    results.push({
      name: cleanText(item.source ?? "") || hostOf(sourceUrl ?? imageUrl),
      imageUrl,
      sourceUrl,
      description: cleanText(item.title ?? ""),
    });
  }
  return results;
}
