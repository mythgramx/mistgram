import { Agent, fetch as undiciFetch } from "undici";
import {
  ProviderError,
  type ChatRequest,
  type ModelInfo,
  type ProviderConfig,
  type StreamChunk,
} from "./types.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("provider");

/** Pooled keep-alive dispatcher shared by every provider request. */
export const dispatcher = new Agent({
  keepAliveTimeout: 60_000,
  keepAliveMaxTimeout: 15 * 60_000,
  keepAliveTimeoutThreshold: 2_000,
  connections: 256,
  pipelining: 1,
  connect: { timeout: 20_000 },
  headersTimeout: 10 * 60_000,
  bodyTimeout: 0,
});

export function normalizeBaseUrl(baseUrl: string): string {
  let base = (baseUrl || "").trim().replace(/\/+$/, "");
  if (!base) throw new ProviderError("Provider base URL is empty");
  if (!/^https?:\/\//i.test(base)) base = `https://${base}`;
  return base;
}

export function authHeaders(cfg: ProviderConfig, extra?: Record<string, string> | null): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
  for (const [k, v] of Object.entries(extra ?? {})) headers[k.toLowerCase()] = v;
  if (cfg.headers) for (const [k, v] of Object.entries(cfg.headers)) headers[k.toLowerCase()] = v;
  return headers;
}

function extractErrorMessage(status: number, text: string): string {
  let detail = text.slice(0, 600);
  try {
    const parsed = JSON.parse(text);
    detail = parsed?.error?.message ?? parsed?.message ?? parsed?.error ?? detail;
    if (typeof detail !== "string") detail = JSON.stringify(detail).slice(0, 600);
  } catch {}
  const hint =
    status === 401 || status === 403
      ? " — check the API key for this provider"
      : status === 404
        ? " — check the base URL and model id"
        : status === 429
          ? " — rate limited by the provider"
          : "";
  return `Provider returned ${status}: ${detail}${hint}`;
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

/** Build the wire body for /chat/completions. Kept lean: only fields models actually accept. */
export function buildRequestBody(req: ChatRequest, stream: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.model,
    messages: sanitizeMessages(req.messages),
    stream,
  };
  if (stream) body.stream_options = { include_usage: true };
  if (req.tools?.length) {
    body.tools = req.tools;
    body.tool_choice = "auto";
  }
  if (typeof req.temperature === "number") body.temperature = req.temperature;
  if (typeof req.maxTokens === "number" && req.maxTokens > 0) body.max_tokens = req.maxTokens;
  if (req.reasoningEffort && req.reasoningEffort !== "default") {
    body.reasoning_effort = req.reasoningEffort;
  }
  if (req.extraBody) Object.assign(body, req.extraBody);
  return body;
}

/** Reasoning traces are never sent back: many providers reject the field. */
export function sanitizeMessages(messages: ChatRequest["messages"]) {
  return messages.map((m) => {
    const out: Record<string, unknown> = { role: m.role, content: m.content ?? "" };
    if (m.tool_calls?.length) out.tool_calls = m.tool_calls;
    if (m.tool_call_id) out.tool_call_id = m.tool_call_id;
    if (m.name) out.name = m.name;
    return out;
  });
}

export function chatUrl(cfg: ProviderConfig): string {
  return `${normalizeBaseUrl(cfg.baseUrl)}/chat/completions`;
}

async function readError(res: { status: number; text: () => Promise<string> }): Promise<never> {
  const text = await res.text().catch(() => "");
  throw new ProviderError(extractErrorMessage(res.status, text), res.status, text);
}

/**
 * Stream a chat completion, yielding normalized deltas the moment the provider sends them.
 * Falls back to a single-shot JSON parse for providers that ignore `stream: true`.
 */
export async function* streamChat(req: ChatRequest): AsyncGenerator<StreamChunk> {
  const headers = authHeaders(req.provider, req.headers);
  const url = chatUrl(req.provider);
  let attempt = 0;

  while (true) {
    attempt++;
    const res = await undiciFetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(buildRequestBody(req, true)),
      dispatcher,
      signal: req.signal,
    }).catch((err: any) => {
      if (err?.name === "AbortError") throw err;
      throw new ProviderError(`Network error contacting ${req.provider.name}: ${err?.message ?? err}`, 0);
    });

    if (!res.ok) {
      if ((res.status === 429 || res.status >= 500) && attempt <= 2) {
        const retryAfter = Number(res.headers.get("retry-after")) || attempt * 1.5;
        await res.body?.cancel().catch(() => {});
        log.warn(`${req.provider.id} ${res.status}, retry ${attempt} in ${retryAfter}s`);
        await sleep(Math.min(retryAfter, 10) * 1000, req.signal);
        continue;
      }
      await readError(res as any);
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream")) {
      const json = (await res.json().catch(() => null)) as any;
      if (!json) throw new ProviderError("Provider returned an empty response", res.status);
      if (json.error) throw new ProviderError(extractErrorMessage(res.status, JSON.stringify(json)), res.status);
      const choice = json.choices?.[0];
      const text = choice?.message?.content;
      const reasoning = choice?.message?.reasoning_content ?? choice?.message?.reasoning;
      if (reasoning) yield { type: "reasoning", text: String(reasoning) };
      if (text) yield { type: "text", text: String(text) };
      for (const [i, tc] of (choice?.message?.tool_calls ?? []).entries()) {
        yield { type: "tool_call", index: i, id: tc.id, name: tc.function?.name, arguments: tc.function?.arguments ?? "" };
      }
      if (json.usage) yield { type: "usage", usage: normalizeUsage(json.usage) };
      yield { type: "finish", reason: choice?.finish_reason ?? "stop" };
      return;
    }

    yield* parseSse(res.body as ReadableStream<Uint8Array>, req.signal);
    return;
  }
}

export function normalizeUsage(u: any) {
  return {
    promptTokens: u?.prompt_tokens ?? u?.input_tokens ?? 0,
    completionTokens: u?.completion_tokens ?? u?.output_tokens ?? 0,
    totalTokens: u?.total_tokens ?? (u?.prompt_tokens ?? 0) + (u?.completion_tokens ?? 0),
    cachedTokens: u?.prompt_tokens_details?.cached_tokens ?? u?.cache_read_input_tokens ?? undefined,
    reasoningTokens: u?.completion_tokens_details?.reasoning_tokens ?? undefined,
  };
}

export async function* parseSse(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<StreamChunk> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const raw = buffer.slice(0, idx);
        buffer = buffer.slice(idx + (buffer[idx] === "\r" ? 4 : 2));
        for (const line of raw.split(/\r?\n/)) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          let json: any;
          try {
            json = JSON.parse(payload);
          } catch {
            continue;
          }
          if (json.error) {
            const msg = json.error?.message ?? JSON.stringify(json.error);
            throw new ProviderError(String(msg), 0);
          }
          const choice = json.choices?.[0];
          const delta = choice?.delta ?? {};
          const reasoning = delta.reasoning_content ?? delta.reasoning ?? delta.thinking;
          if (typeof reasoning === "string" && reasoning) yield { type: "reasoning", text: reasoning };
          if (typeof delta.content === "string" && delta.content) yield { type: "text", text: delta.content };
          if (Array.isArray(delta.content)) {
            for (const part of delta.content) {
              if (typeof part?.text === "string" && part.text) yield { type: "text", text: part.text };
            }
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              yield {
                type: "tool_call",
                index: typeof tc.index === "number" ? tc.index : 0,
                id: tc.id,
                name: tc.function?.name,
                arguments: tc.function?.arguments,
              };
            }
          }
          if (json.usage) yield { type: "usage", usage: normalizeUsage(json.usage) };
          if (choice?.finish_reason) yield { type: "finish", reason: choice.finish_reason };
        }
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/** Discover models from a provider's /models (or Ollama /api/tags) endpoint. */
export async function listModels(cfg: ProviderConfig, def?: { modelsUrl?: (b: string) => string }): Promise<ModelInfo[]> {
  const base = normalizeBaseUrl(cfg.baseUrl);
  const url = cfg.modelsUrl?.trim()
    ? /^https?:\/\//i.test(cfg.modelsUrl)
      ? cfg.modelsUrl
      : `${base}/${cfg.modelsUrl.replace(/^\/+/, "")}`
    : (def?.modelsUrl?.(base) ?? `${base}/models`);

  const res = await undiciFetch(url, {
    method: "GET",
    headers: authHeaders(cfg),
    dispatcher,
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) await readError(res as any);
  const json: any = await res.json();
  return normalizeModelList(json);
}

export function normalizeModelList(json: any): ModelInfo[] {
  const raw: any[] = Array.isArray(json)
    ? json
    : Array.isArray(json?.data)
      ? json.data
      : Array.isArray(json?.models)
        ? json.models
        : Array.isArray(json?.results)
          ? json.results
          : [];
  const out: ModelInfo[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const id = typeof item === "string" ? item : (item?.id ?? item?.name ?? item?.model);
    if (!id || typeof id !== "string") continue;
    const key = id.replace(/^models\//, "");
    if (seen.has(key)) continue;
    seen.add(key);
    const pricing = item?.pricing ?? {};
    const inputPrice = Number(pricing.prompt ?? item?.input_price ?? NaN);
    const outputPrice = Number(pricing.completion ?? item?.output_price ?? NaN);
    const ctx = item?.context_length ?? item?.context_window ?? item?.max_context_length ?? item?.limit?.context;
    const modalities: string[] = item?.architecture?.input_modalities ?? item?.modalities?.input ?? [];
    out.push({
      id: key,
      name: item?.name ?? item?.display_name ?? key,
      contextWindow: Number.isFinite(Number(ctx)) && Number(ctx) > 0 ? Number(ctx) : null,
      maxOutput: Number.isFinite(Number(item?.max_output_tokens ?? item?.limit?.output))
        ? Number(item?.max_output_tokens ?? item?.limit?.output)
        : null,
      // OpenRouter-style providers report price per token; Mistgram stores USD per 1M tokens.
      inputPrice: Number.isFinite(inputPrice) ? (inputPrice > 0 && inputPrice < 0.01 ? inputPrice * 1e6 : inputPrice) : null,
      outputPrice: Number.isFinite(outputPrice) ? (outputPrice > 0 && outputPrice < 0.01 ? outputPrice * 1e6 : outputPrice) : null,
      vision: modalities.length ? modalities.includes("image") : null,
      tools: typeof item?.tool_call === "boolean" ? item.tool_call : null,
      reasoning: typeof item?.reasoning === "boolean" ? item.reasoning : null,
      source: "auto",
    });
  }
  return out;
}
