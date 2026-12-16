import type { ImageResult, WebResult } from "./types.ts";
import { cleanText, fetchText, hostOf } from "./util.ts";

function tavilyEndpoint(): string {
  return process.env.MISTGRAM_TAVILY_URL ?? "https://api.tavily.com/search";
}

interface TavilyResult {
  title?: string;
  url?: string;
  content?: string;
}

interface TavilyImage {
  url?: string;
  description?: string;
}

interface TavilyResponse {
  results?: TavilyResult[];
  images?: (string | TavilyImage)[];
  detail?: { error?: string } | string;
  error?: string;
}

async function callTavily(body: Record<string, unknown>, key: string, signal?: AbortSignal): Promise<TavilyResponse> {
  const response = await fetchText(tavilyEndpoint(), {
    method: "POST",
    signal,
    timeoutMs: 60_000,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ ...body, api_key: key }),
  });

  let parsed: TavilyResponse;
  try {
    parsed = JSON.parse(response.text || "{}") as TavilyResponse;
  } catch {
    throw new Error(`Tavily returned an unexpected response (${response.status}).`);
  }
  if (!response.ok) {
    const detail = typeof parsed.detail === "string" ? parsed.detail : parsed.detail?.error;
    throw new Error(`Tavily rejected the request (${response.status}): ${detail ?? parsed.error ?? "check the API key"}`);
  }
  return parsed;
}

export async function tavilyWebSearch(query: string, key: string, limit: number, signal?: AbortSignal): Promise<WebResult[]> {
  const body = await callTavily(
    {
      query,
      max_results: limit,
      search_depth: "basic",
      include_answer: false,
      include_raw_content: false,
      include_images: false,
    },
    key,
    signal,
  );

  const results: WebResult[] = [];
  for (const item of body.results ?? []) {
    if (results.length >= limit) break;
    const url = String(item.url ?? "").trim();
    if (!url) continue;
    results.push({
      title: cleanText(item.title ?? ""),
      url,
      description: cleanText(item.content ?? ""),
    });
  }
  return results;
}

export async function tavilyImageSearch(query: string, key: string, limit: number, signal?: AbortSignal): Promise<ImageResult[]> {
  const body = await callTavily(
    {
      query,
      max_results: Math.min(limit, 20),
      search_depth: "basic",
      include_answer: false,
      include_images: true,
      include_image_descriptions: true,
    },
    key,
    signal,
  );

  const results: ImageResult[] = [];
  for (const item of body.images ?? []) {
    if (results.length >= limit) break;
    const url = typeof item === "string" ? item : String(item.url ?? "");
    if (!url) continue;
    results.push({
      name: hostOf(url),
      imageUrl: url,
      sourceUrl: null,
      description: typeof item === "string" ? "" : cleanText(item.description ?? ""),
    });
  }
  return results;
}
