import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-fatch-"));
process.env.MISTGRAM_ROOT = root;

const PAGES: Record<string, string> = {
  "/": `<!doctype html><html lang="en"><head>
    <title>Root page</title>
    <meta name="description" content="Root description">
    <meta property="og:site_name" content="Example Site">
  </head><body>
    <nav><a href="/nav">Navigation</a></nav>
    <main>
      <h1>Root heading</h1>
      <p>Root body copy with <a href="/child">a child link</a>.</p>
      <a href="/deep">Deep link</a>
      <img src="/pic.png" alt="Picture">
    </main>
  </body></html>`,
  "/child": `<!doctype html><html><head><title>Child page</title></head>
    <body><main><h1>Child heading</h1><p>Child body</p><a href="/grandchild">Grandchild</a></main></body></html>`,
  "/deep": `<!doctype html><html><head><title>Deep page</title></head>
    <body><main><h1>Deep heading</h1></main></body></html>`,
  "/grandchild": `<!doctype html><html><head><title>Grandchild page</title></head>
    <body><main><h1>Grandchild heading</h1></main></body></html>`,
};

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/json") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, items: [1, 2, 3] }));
    return;
  }
  if (url.pathname === "/binary") {
    res.writeHead(200, { "content-type": "image/png" });
    res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    return;
  }
  if (url.pathname === "/v2/scrape") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        success: true,
        data: {
          markdown: "# Firecrawl heading\n\nFirecrawl body",
          metadata: {
            title: "Firecrawl title",
            description: "Firecrawl description",
            sourceURL: "https://example.com/firecrawled",
          },
        },
      }),
    );
    return;
  }
  const page = PAGES[url.pathname];
  if (!page) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(page);
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const address = server.address();
if (!address || typeof address === "string") throw new Error("Test server failed to bind");
const base = `http://127.0.0.1:${address.port}`;

process.env.MISTGRAM_FIRECRAWL_URL = `${base}/v2`;

const { ensureDatadir } = await import("../../datadir/index.ts");
ensureDatadir();
const { db } = await import("../../db/index.ts");
await db.init();
const { repo } = await import("../../db/repo.ts");
const { fatchWebUrlsTool } = await import("./tool.ts");

const ctx = () => ({
  workspace: root,
  sessionId: "fatchsession",
  signal: new AbortController().signal,
  model: {},
});

const call = (overrides: Record<string, unknown>) =>
  fatchWebUrlsTool.execute(
    {
      url: base,
      format: "markdown",
      crawl: false,
      maxPages: 6,
      maxDepth: 2,
      extractImages: true,
      extractLinks: true,
      ...overrides,
    } as any,
    ctx(),
  );

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("fatch_web_urls extracts Markdown, metadata, links and images from one page", async () => {
  const result: any = await call({});
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /Title: Root page/);
  assert.match(result.output, /Description: Root description/);
  assert.match(result.output, /Site: Example Site/);
  assert.match(result.output, /# Root heading/);
  assert.match(result.output, /\[a child link\]\(http:\/\/127\.0\.0\.1:\d+\/child\)/);
  assert.match(result.output, /!\[Picture\]/);
  assert.match(result.output, /Links \(2\):/);
  assert.match(result.output, /Images \(1\):/);
  assert.doesNotMatch(result.output, /Navigation/);
});

test("fatch_web_urls returns plain text without Markdown markers", async () => {
  const result: any = await call({ format: "text" });
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /Root heading/);
  assert.doesNotMatch(result.output, /# Root heading/);
});

test("fatch_web_urls returns JSON when asked", async () => {
  const result: any = await call({ format: "json" });
  assert.equal(result.isError, undefined, result.output);
  const parsed = JSON.parse(result.output);
  assert.equal(parsed.provider, "builtin");
  assert.equal(parsed.pages.length, 1);
  assert.equal(parsed.pages[0].title, "Root page");
  assert.match(parsed.pages[0].content, /Root heading/);
});

test("fatch_web_urls autodetects JSON responses", async () => {
  const result: any = await call({ url: `${base}/json`, format: "autodetect" });
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /"ok": true/);
});

test("fatch_web_urls crawls same-site pages within maxPages and maxDepth", async () => {
  const result: any = await call({ crawl: true, maxPages: 2, maxDepth: 1 });
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /Crawled 2 pages/);
  assert.match(result.output, /Root heading/);
  assert.match(result.output, /Child heading/);
  assert.doesNotMatch(result.output, /Deep heading/);
});

test("fatch_web_urls stops at maxDepth", async () => {
  const result: any = await call({ crawl: true, maxPages: 6, maxDepth: 1 });
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /Crawled 3 pages/);
  assert.match(result.output, /Deep heading/);
  assert.doesNotMatch(result.output, /Grandchild heading/);
});

test("fatch_web_urls reports binary content instead of guessing", async () => {
  const result: any = await call({ url: `${base}/binary` });
  assert.equal(result.isError, true);
  assert.match(result.output, /cannot be extracted/);
});

test("fatch_web_urls uses Firecrawl when it is selected and configured", async () => {
  await repo.setSetting("scrape_provider", "firecrawl");
  await repo.setSetting("scrape_firecrawl_key", "fc-test-key");

  const result: any = await call({ url: "https://example.com/firecrawled" });
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /Title: Firecrawl title/);
  assert.match(result.output, /Firecrawl heading/);
  assert.match(result.output, /Firecrawl description/);
});

test("fatch_web_urls explains a missing Firecrawl key", async () => {
  await repo.setSetting("scrape_provider", "firecrawl");
  await repo.setSetting("scrape_firecrawl_key", "");

  const result: any = await call({ url: "https://example.com/firecrawled" });
  assert.equal(result.isError, true);
  assert.match(result.output, /no API key is configured/);
  assert.match(result.output, /built-in scraper/);
});
