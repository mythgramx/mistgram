/** Webhook authentication, payload filtering and prompt templating. */

import { createHmac, timingSafeEqual } from "node:crypto";
import type { WebhookConfig, WebhookFilter } from "./types.ts";

const MAX_TEMPLATE_VALUE = 20_000;

export interface WebhookRequest {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  query: Record<string, string>;
  /** Raw body exactly as received, so HMAC signatures verify. */
  bodyText: string;
  /** Parsed JSON body, when the payload was JSON. */
  body: unknown;
}

export type WebhookCheck = { ok: true } | { ok: false; status: number; message: string };

export function headerValue(headers: WebhookRequest["headers"], name: string): string {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    if (Array.isArray(value)) return value[0] ?? "";
    return value ?? "";
  }
  return "";
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Constant-time comparison used for the URL secret and header tokens. */
export function secretMatches(expected: string, received: string): boolean {
  if (!expected || !received) return false;
  return safeEqual(expected, received);
}

function hmacHex(secret: string, body: string): string {
  return createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

function signatureMatches(secret: string, body: string, signature: string): boolean {
  const raw = signature.trim().replace(/^sha256=/i, "");
  if (!raw) return false;
  const expectedHex = hmacHex(secret, body);
  if (safeEqual(expectedHex, raw.toLowerCase())) return true;
  const expectedBase64 = createHmac("sha256", secret).update(body, "utf8").digest("base64");
  return safeEqual(expectedBase64, raw);
}

/** Check the request against the configured authentication mode. */
export function verifyWebhookAuth(config: WebhookConfig, request: WebhookRequest): WebhookCheck {
  if (!config.methods.includes(request.method as "POST" | "GET")) {
    return { ok: false, status: 405, message: `This webhook accepts ${config.methods.join(" and ")} only.` };
  }
  if (config.authMode === "header") {
    const received = headerValue(request.headers, config.headerName);
    if (!secretMatches(config.headerValue, received)) {
      return { ok: false, status: 401, message: `Missing or invalid ${config.headerName} header.` };
    }
    return { ok: true };
  }
  if (config.authMode === "hmac") {
    const signature = headerValue(request.headers, config.signatureHeader);
    if (!signature) {
      return { ok: false, status: 401, message: `Missing signature header: ${config.signatureHeader}.` };
    }
    if (!signatureMatches(config.hmacSecret, request.bodyText, signature)) {
      return { ok: false, status: 401, message: "The request signature does not match this automation's secret." };
    }
  }
  return { ok: true };
}

/** Read a dotted path (`issue.fields.project.key`, `items.0.name`) out of a JSON payload. */
export function readPath(body: unknown, path: string): unknown {
  if (!path.trim()) return undefined;
  const segments = path
    .replace(/\[(\d+)\]/g, ".$1")
    .split(".")
    .map((segment) => segment.trim())
    .filter(Boolean);
  let current: unknown = body;
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0) return undefined;
      current = current[index];
      continue;
    }
    if (typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function asText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

/** Does the payload satisfy the configured filter? No filter always matches. */
export function matchFilter(filter: WebhookFilter | null, body: unknown): boolean {
  if (!filter) return true;
  const value = readPath(body, filter.path);
  switch (filter.operator) {
    case "exists":
      return value !== undefined && value !== null && value !== "";
    case "equals":
      return asText(value) === filter.value;
    case "not_equals":
      return asText(value) !== filter.value;
    case "contains":
      if (Array.isArray(value)) return value.some((entry) => asText(entry) === filter.value);
      return asText(value).toLowerCase().includes(filter.value.toLowerCase());
    case "starts_with":
      return asText(value).startsWith(filter.value);
    case "matches": {
      try {
        return new RegExp(filter.value).test(asText(value));
      } catch {
        return false;
      }
    }
    default:
      return true;
  }
}

function clip(value: string, max = MAX_TEMPLATE_VALUE): string {
  return value.length > max ? `${value.slice(0, max)}\n… [truncated ${value.length - max} chars]` : value;
}

export function webhookEventName(config: WebhookConfig, request: WebhookRequest): string {
  return headerValue(request.headers, config.eventHeader).trim() || "webhook";
}

function payloadText(request: WebhookRequest): string {
  if (request.body !== null && request.body !== undefined && typeof request.body === "object") {
    try {
      return JSON.stringify(request.body, null, 2);
    } catch {
      // fall through to the raw text
    }
  }
  return request.bodyText;
}

/**
 * Fill `{{placeholders}}` in the prompt. Supported: payload, body, event, method,
 * field:<path>, header:<name>, query:<name>. The payload is appended when the prompt does not
 * reference it and `appendPayload` is on, so a webhook automation is useful by default.
 */
export function renderWebhookPrompt(prompt: string, config: WebhookConfig, request: WebhookRequest): string {
  const event = webhookEventName(config, request);
  const json = payloadText(request);
  let usedPayload = false;

  const rendered = prompt.replace(/\{\{\s*([a-zA-Z]+)(?::([^}]+))?\s*\}\}/g, (match, kind: string, arg: string | undefined) => {
    switch (kind.toLowerCase()) {
      case "payload":
        usedPayload = true;
        return clip(json);
      case "body":
        usedPayload = true;
        return clip(request.bodyText);
      case "event":
        return event;
      case "method":
        return request.method;
      case "field": {
        const value = readPath(request.body, arg ?? "");
        return clip(asText(value));
      }
      case "header":
        return clip(headerValue(request.headers, arg ?? ""));
      case "query":
        return clip(request.query[(arg ?? "").trim()] ?? "");
      default:
        return match;
    }
  });

  const text = config.appendPayload && !usedPayload
    ? `${rendered}\n\n[Webhook event: ${event} (${request.method})]\n${clip(json)}`
    : rendered;
  return clip(text, 60_000);
}

/** Stored on the run so the history can show what arrived. */
export function webhookPayloadRecord(request: WebhookRequest): string {
  return clip(payloadText(request), MAX_TEMPLATE_VALUE);
}

export { hmacHex };
