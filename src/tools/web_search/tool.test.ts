import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-web-search-"));
process.env.MISTGRAM_ROOT = root;

function ddgHtml(count: number): string {
  const items = Array.from({ length: count }, (_, index) => {
    const target = encodeURIComponent(`https://example.com/page-${index + 1}`);
    const snippet = `${"alpha beta gamma delta epsilon ".repeat(8)}result ${index + 1}`;
    return `<div class="result results_links web-result">
      <h2 class="result__title">
        <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${target}&amp;rut=abc">Result ${index + 1}</a>
      </h2>
      <a class="result__snippet" href="https://example.com/page-${index + 1}">${snippet}</a>
      <a class="result__url" href="https://example.com/page-${index + 1}">example.com/page-${index + 1}</a>
    </div>`;
  });
  return `<html><body>${items.join("\n")}</body></html>`;
}

function bingHtml(count: number): string {
  const items = Array.from({ length: count }, (_, index) => {
    const target = `https://bing-target.example/page-${index + 1}`;
    const wrapped = `a1${Buffer.from(target, "utf8").toString("base64url")}`;
    return `<li class="b_algo" data-id iid=SERP.1>
      <h2><a href="https://www.bing.com/ck/a?!&amp;&amp;p=abc&amp;u=${wrapped}&amp;ntb=1">Bing result ${index + 1}</a></h2>
      <div class="b_caption"><p class="b_lineclamp4">Bing snippet ${index + 1}</p></div>
    </li>`;
  });
  return `<html><body><ol id="b_results">${items.join("\n")}</ol></body></html>`;
}

/** The captcha page DuckDuckGo serves to flagged addresses: HTTP 202 plus anomaly markup. */
const DDG_CAPTCHA_HTML = `<html><body>
  <form id="challenge-form" action="/anomaly.js"><div class="anomaly-modal">
  Unfortunately, bots use DuckDuckGo too. Please complete the following challenge to confirm this search was made by a human.
  </div></form></body></html>`;

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/ddg-home") {
    res.writeHead(200, { "content-type": "text/html", "set-cookie": ["vqd=test-vqd; Path=/; HttpOnly"] });
    res.end("<html><body>home</body></html>");
    return;
  }
  if (url.pathname === "/ddg-captcha") {
    res.writeHead(202, { "content-type": "text/html" });
    res.end(DDG_CAPTCHA_HTML);
    return;
  }
  if (url.pathname === "/bing") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(bingHtml(8));
    return;
  }
  if (url.pathname === "/bing-blocked") {
    res.writeHead(403, { "content-type": "text/html" });
    res.end("<html><body>unusual traffic</body></html>");
    return;
  }
  if (url.pathname === "/ddg-html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(ddgHtml(20));
    return;
  }
  if (url.pathname === "/ddg-lite") {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><body><table></table></body></html>");
    return;
  }
  if (url.pathname === "/tavily") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        results: [
          {
            title: "Tavily result",
            url: "https://tavily.example/page",
            content: "tavily description text",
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
process.env.MISTGRAM_DDG_HTML_URL = `${base}/ddg-html`;
process.env.MISTGRAM_DDG_LITE_URL = `${base}/ddg-lite`;
process.env.MISTGRAM_BING_URL = `${base}/bing`;
process.env.MISTGRAM_TAVILY_URL = `${base}/tavily`;

const { ensureDatadir } = await import("../../datadir/index.ts");
ensureDatadir();
const { db } = await import("../../db/index.ts");
await db.init();
const { repo } = await import("../../db/repo.ts");
const { webSearchTool } = await import("./tool.ts");

const ctx = () => ({
  workspace: root,
  sessionId: "websearchsession",
  signal: new AbortController().signal,
  model: {},
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("web_search uses keyless DuckDuckGo by default and caps results at 15", async () => {
  const result: any = await webSearchTool.execute({ query: "open source agents" }, ctx());
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /15 results, DuckDuckGo/);
  assert.match(result.output, /https:\/\/example\.com\/page-1/);
  assert.match(result.output, /\.\.\.\.\.\.\.\.\./);
  assert.doesNotMatch(result.output, /page-16/);
});

test("web_search follows the configured provider and key", async () => {
  await repo.setSetting("search_provider", "tavily");
  await repo.setSetting("search_tavily_key", "tvly-test-key");

  const result: any = await webSearchTool.execute({ query: "agents" }, ctx());
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /1 results, Tavily/);
  assert.match(result.output, /https:\/\/tavily\.example\/page/);
  assert.match(result.output, /tavily description text/);
});

test("web_search reports an actionable error when the provider has no key", async () => {
  await repo.setSetting("search_provider", "tavily");
  await repo.setSetting("search_tavily_key", "");

  const result: any = await webSearchTool.execute({ query: "agents" }, ctx());
  assert.equal(result.isError, true);
  assert.match(result.output, /no API key is configured/);
  assert.match(result.output, /Settings → Search/);
});

test("web_search falls back to Bing when DuckDuckGo serves a captcha", async () => {
  await repo.setSetting("search_provider", "duckduckgo");
  const original = process.env.MISTGRAM_DDG_HTML_URL;
  process.env.MISTGRAM_DDG_HTML_URL = `${base}/ddg-captcha`;
  try {
    const result: any = await webSearchTool.execute({ query: "asyncio" }, ctx());
    assert.equal(result.isError, undefined, result.output);
    assert.match(result.output, /8 results, Bing/);
    assert.match(result.output, /https:\/\/bing-target\.example\/page-1/);
    assert.match(result.output, /Bing snippet 1/);
    assert.match(result.output, /DuckDuckGo could not answer \(captcha challenge on automated traffic\)/);
    assert.match(result.output, /Settings → Search/);
  } finally {
    process.env.MISTGRAM_DDG_HTML_URL = original;
  }
});

test("web_search reports both keyless engines when neither answers", async () => {
  await repo.setSetting("search_provider", "duckduckgo");
  const htmlUrl = process.env.MISTGRAM_DDG_HTML_URL;
  const bingUrl = process.env.MISTGRAM_BING_URL;
  process.env.MISTGRAM_DDG_HTML_URL = `${base}/ddg-captcha`;
  process.env.MISTGRAM_BING_URL = `${base}/bing-blocked`;
  try {
    const result: any = await webSearchTool.execute({ query: "asyncio" }, ctx());
    assert.equal(result.isError, true);
    assert.match(result.output, /both keyless engines/);
    assert.match(result.output, /captcha challenge/);
    assert.match(result.output, /Bing refused/);
    assert.match(result.output, /Configure Tavily, Exa or SerpAPI/);
  } finally {
    process.env.MISTGRAM_DDG_HTML_URL = htmlUrl;
    process.env.MISTGRAM_BING_URL = bingUrl;
  }
});

test("web_search rejects an empty query", async () => {
  const result: any = await webSearchTool.execute({ query: "   " }, ctx());
  assert.equal(result.isError, true);
  assert.match(result.output, /query is required/);
});
