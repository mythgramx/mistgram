import assert from "node:assert/strict";
import { test } from "node:test";
import {
  oauthCallbackUrl,
  publicBaseUrl,
  rememberPublicBaseUrl,
  requestBaseUrl,
  resetPublicBaseUrl,
} from "./public-url.ts";

test("requestBaseUrl prefers forwarded proxy headers", () => {
  const base = requestBaseUrl(
    {
      host: "127.0.0.1:1000",
      "x-forwarded-host": "app.example.com",
      "x-forwarded-proto": "https",
    },
    "http",
  );
  assert.equal(base, "https://app.example.com");
});

test("requestBaseUrl falls back to host and protocol", () => {
  assert.equal(requestBaseUrl({ host: "localhost:1000" }, "http"), "http://localhost:1000");
  assert.equal(requestBaseUrl({ host: "10.0.0.4:1000" }, "https"), "https://10.0.0.4:1000");
  assert.equal(requestBaseUrl({}, "http"), null);
});

test("the agent tool path uses the browser origin, not the loopback default", () => {
  resetPublicBaseUrl();
  assert.equal(oauthCallbackUrl(), "http://127.0.0.1:1000/api/mcp/oauth/callback");

  rememberPublicBaseUrl(requestBaseUrl({ host: "127.0.0.1:1000" }, "http"));
  assert.equal(publicBaseUrl(), "http://127.0.0.1:1000");

  rememberPublicBaseUrl(requestBaseUrl({ "x-forwarded-host": "work-1.example.dev", "x-forwarded-proto": "https" }, "http"));
  assert.equal(publicBaseUrl(), "https://work-1.example.dev");
  assert.equal(oauthCallbackUrl(), "https://work-1.example.dev/api/mcp/oauth/callback");

  // A local health check or curl must not drag the callback back to loopback.
  rememberPublicBaseUrl("http://127.0.0.1:1000");
  assert.equal(oauthCallbackUrl(), "https://work-1.example.dev/api/mcp/oauth/callback");
});

test("MISTGRAM_PUBLIC_URL wins over learned origins", () => {
  resetPublicBaseUrl();
  rememberPublicBaseUrl("https://learned.example.dev");
  process.env.MISTGRAM_PUBLIC_URL = "https://configured.example.dev/";
  try {
    assert.equal(oauthCallbackUrl(), "https://configured.example.dev/api/mcp/oauth/callback");
  } finally {
    delete process.env.MISTGRAM_PUBLIC_URL;
    resetPublicBaseUrl();
  }
});
