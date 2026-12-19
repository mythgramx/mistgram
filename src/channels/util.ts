import { createHash, timingSafeEqual } from "node:crypto";
import { basename, extname } from "node:path";

export const MAX_INBOUND_BYTES = 25 * 1024 * 1024;
export const MAX_INBOUND_FILES = 10;

export function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Split text into chunks that respect a platform limit, preferring newlines and spaces. */
export function chunkText(text: string, limit: number): string[] {
  const value = text.trim();
  if (!value) return [];
  if (value.length <= limit) return [value];
  const chunks: string[] = [];
  let rest = value;
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    const cut = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(" "));
    const end = cut > limit * 0.6 ? cut : limit;
    chunks.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
  ".zip": "application/zip",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function mimeFor(path: string): string {
  return MIME_BY_EXT[extname(path).toLowerCase()] ?? "application/octet-stream";
}

/** A filename that cannot escape its directory on any platform. */
export function safeName(value: string, fallback = "file"): string {
  const base = basename(String(value || fallback).replace(/\\/g, "/"))
    .replace(/[<>:"/\\|?*]/g, "-")
    .replace(/\p{Cc}/gu, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return base || fallback;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) =>
    char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : char === '"' ? "&quot;" : "&#39;",
  );
}

export interface HttpResult {
  status: number;
  headers: Headers;
  text: string;
  bytes: Uint8Array;
}

/** Fetch with a hard timeout and an optional caller signal; never throws on a non-2xx status. */
export async function httpRequest(
  url: string,
  init: RequestInit = {},
  timeoutMs = 30_000,
): Promise<HttpResult> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const response = await fetch(url, { ...init, signal });
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    status: response.status,
    headers: response.headers,
    text: new TextDecoder().decode(bytes),
    bytes,
  };
}

export async function httpJson<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 30_000,
): Promise<T> {
  const result = await httpRequest(url, init, timeoutMs);
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`${result.status} ${result.text.slice(0, 400)}`);
  }
  return result.text ? (JSON.parse(result.text) as T) : ({} as T);
}

/** Download a URL into a capped buffer. */
export async function downloadBytes(
  url: string,
  init: RequestInit = {},
  maxBytes = MAX_INBOUND_BYTES,
): Promise<{ bytes: Buffer; mime: string; name: string | null }> {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > maxBytes) throw new Error(`File is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  const array = new Uint8Array(await response.arrayBuffer());
  if (array.byteLength > maxBytes) throw new Error(`File is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  const disposition = response.headers.get("content-disposition") ?? "";
  const name = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1] ?? null;
  return {
    bytes: Buffer.from(array),
    mime: response.headers.get("content-type")?.split(";")[0] ?? "application/octet-stream",
    name: name ? decodeURIComponent(name) : null,
  };
}

/** Discord/Telegram/Slack use different casing for the same signature header. */
export function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  const direct = headers[name.toLowerCase()] ?? headers[name];
  if (Array.isArray(direct)) return direct[0] ?? null;
  return direct ?? null;
}

export function sha1Hex(value: string): string {
  return createHash("sha1").update(value).digest("hex");
}

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Minimal XML text extraction for WeChat messages (no entity-heavy documents). */
export function xmlText(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))\\s*</${tag}>`).exec(xml);
  if (!match) return null;
  const value = match[1] ?? match[2] ?? "";
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Parse a simple urlencoded body without pulling in a dependency. */
export function parseFormBody(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of body.split("&")) {
    if (!pair) continue;
    const [key, value = ""] = pair.split("=");
    out[decodeURIComponent(key.replace(/\+/g, " "))] = decodeURIComponent(value.replace(/\+/g, " "));
  }
  return out;
}

export function absoluteHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}
