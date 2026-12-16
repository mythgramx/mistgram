import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-image-search-"));
process.env.MISTGRAM_ROOT = root;

function bingImagesHtml(count: number): string {
  const items = Array.from({ length: count }, (_, index) => {
    const payload = JSON.stringify({
      murl: `https://bing-cdn.example/image-${index + 1}.jpg`,
      purl: `https://bing-source.example/gallery/${index + 1}`,
      t: `Bing image ${index + 1}`,
    }).replace(/"/g, "&quot;");
    return `<a class="iusc" m="${payload}" href="#"></a>`;
  });
  return `<html><body><div id="mmComponent_images_1">${items.join("\n")}</div></body></html>`;
}

const DDG_CAPTCHA_HTML = `<html><body><form id="challenge-form"><div class="anomaly-modal">
Unfortunately, bots use DuckDuckGo too.</div></form></body></html>`;

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/ddg-home") {
    res.writeHead(200, { "content-type": "text/html", "set-cookie": ["vqd=test-vqd; Path=/"] });
    res.end("<html><body>home</body></html>");
    return;
  }
  if (url.pathname === "/images-captcha" || url.pathname === "/html-captcha") {
    res.writeHead(202, { "content-type": "text/html" });
    res.end(DDG_CAPTCHA_HTML);
    return;
  }
  if (url.pathname === "/bing-images") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(bingImagesHtml(12));
    return;
  }
  if (url.pathname === "/images-page") {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<html><body><div id="ddg" data-vqd="4-1234567890"></div><script>vqd="4-1234567890";</script></body></html>`);
    return;
  }
  if (url.pathname === "/ddg-html") {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><body>no token</body></html>");
    return;
  }
  if (url.pathname === "/i.js") {
    const results = Array.from({ length: 40 }, (_, index) => ({
      title: `Image ${index + 1}`,
      image: `https://cdn.example.com/image-${index + 1}.jpg`,
      url: `https://source.example.com/gallery/${index + 1}`,
      source: "source.example.com",
    }));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ results }));
    return;
  }
  if (url.pathname === "/tavily") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        results: [],
        images: [
          { url: "https://tavily.example/one.png", description: "A test image" },
          "https://tavily.example/two.png",
        ],
      }),
    );
    return;
  }
  if (url.pathname === "/serpapi") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        images_results: [
          {
            title: "Serp image",
            link: "https://serp.example/page",
            original: "https://serp.example/original.png",
            source: "serp.example",
          },
        ],
      }),
    );
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const address = server.address();
if (!address || typeof address === "string") throw new Error("Test server failed to bind");
const base = `http://127.0.0.1:${address.port}`;

process.env.MISTGRAM_DDG_HOME_URL = `${base}/ddg-home`;
process.env.MISTGRAM_DDG_IMAGES_URL = `${base}/images-page`;
process.env.MISTGRAM_DDG_HTML_URL = `${base}/ddg-html`;
process.env.MISTGRAM_DDG_IJS_URL = `${base}/i.js`;
process.env.MISTGRAM_BING_IMAGES_URL = `${base}/bing-images`;
process.env.MISTGRAM_TAVILY_URL = `${base}/tavily`;
process.env.MISTGRAM_SERPAPI_URL = `${base}/serpapi`;

const { ensureDatadir } = await import("../../datadir/index.ts");
ensureDatadir();
const { db } = await import("../../db/index.ts");
await db.init();
const { repo } = await import("../../db/repo.ts");
const { imageSearchTool } = await import("./tool.ts");

const ctx = () => ({
  workspace: root,
  sessionId: "imagesearchsession",
  signal: new AbortController().signal,
  model: {},
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("image_search returns direct image URLs from DuckDuckGo and caps at 30", async () => {
  await repo.setSetting("search_provider", "duckduckgo");
  const result: any = await imageSearchTool.execute({ query: "mountains" }, ctx());
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /30 results, DuckDuckGo/);
  assert.match(result.output, /source\.example\.com — https:\/\/cdn\.example\.com\/image-1\.jpg/);
  assert.match(result.output, /page: https:\/\/source\.example\.com\/gallery\/1/);
  assert.doesNotMatch(result.output, /image-31\.jpg/);
});

test("image_search routes Exa to DuckDuckGo because Exa has no image search", async () => {
  await repo.setSetting("search_provider", "exa");
  const result: any = await imageSearchTool.execute({ query: "mountains" }, ctx());
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /DuckDuckGo/);
  assert.match(result.output, /Exa has no image search/);
});

test("image_search uses Tavily images when Tavily is selected", async () => {
  await repo.setSetting("search_provider", "tavily");
  await repo.setSetting("search_tavily_key", "tvly-test-key");
  const result: any = await imageSearchTool.execute({ query: "mountains" }, ctx());
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /Tavily/);
  assert.match(result.output, /https:\/\/tavily\.example\/one\.png/);
  assert.match(result.output, /A test image/);
});

test("image_search uses SerpAPI images when SerpAPI is selected", async () => {
  await repo.setSetting("search_provider", "serpapi");
  await repo.setSetting("search_serpapi_key", "serp-test-key");
  const result: any = await imageSearchTool.execute({ query: "mountains" }, ctx());
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /SerpAPI/);
  assert.match(result.output, /serp\.example — https:\/\/serp\.example\/original\.png/);
  assert.match(result.output, /page: https:\/\/serp\.example\/page/);
});

test("image_search falls back to Bing images when DuckDuckGo serves a captcha", async () => {
  await repo.setSetting("search_provider", "duckduckgo");
  const images = process.env.MISTGRAM_DDG_IMAGES_URL;
  const html = process.env.MISTGRAM_DDG_HTML_URL;
  process.env.MISTGRAM_DDG_IMAGES_URL = `${base}/images-captcha`;
  process.env.MISTGRAM_DDG_HTML_URL = `${base}/html-captcha`;
  try {
    const result: any = await imageSearchTool.execute({ query: "mountains" }, ctx());
    assert.equal(result.isError, undefined, result.output);
    assert.match(result.output, /12 results, Bing/);
    assert.match(result.output, /https:\/\/bing-cdn\.example\/image-1\.jpg/);
    assert.match(result.output, /page: https:\/\/bing-source\.example\/gallery\/1/);
    assert.match(result.output, /Bing handled this image search/);
  } finally {
    process.env.MISTGRAM_DDG_IMAGES_URL = images;
    process.env.MISTGRAM_DDG_HTML_URL = html;
  }
});
