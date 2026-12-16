import type { WebResult } from "./types.ts";
import { cleanText, fetchText } from "./util.ts";

function exaEndpoint(): string {
  return process.env.MISTGRAM_EXA_URL ?? "https://api.exa.ai/search";
}

interface ExaResult {
  title?: string;
  url?: string;
  text?: string;
  summary?: string;
  publishedDate?: string;
}

interface ExaResponse {
  results?: ExaResult[];
  error?: string;
  message?: string;
}

/** Exa has no image search endpoint; callers route image queries to DuckDuckGo. */
export async function exaWebSearch(query: string, key: string, limit: number, signal?: AbortSignal): Promise<WebResult[]> {
  const response = await fetchText(exaEndpoint(), {
    method: "POST",
    signal,
    timeoutMs: 60_000,
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
    },
    body: JSON.stringify({
      query,
      numResults: limit,
      type: "auto",
      contents: { text: { maxCharacters: 600 } },
    }),
  });

  let parsed: ExaResponse;
  try {
    parsed = JSON.parse(response.text || "{}") as ExaResponse;
  } catch {
    throw new Error(`Exa returned an unexpected response (${response.status}).`);
  }
  if (!response.ok) {
    throw new Error(`Exa rejected the request (${response.status}): ${parsed.error ?? parsed.message ?? "check the API key"}`);
  }

  const results: WebResult[] = [];
  for (const item of parsed.results ?? []) {
    if (results.length >= limit) break;
    const url = String(item.url ?? "").trim();
    if (!url) continue;
    results.push({
      title: cleanText(item.title ?? ""),
      url,
      description: cleanText(item.text ?? item.summary ?? ""),
    });
  }
  return results;
}
