import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-search-settings-"));
process.env.MISTGRAM_ROOT = root;
delete process.env.TAVILY_API_KEY;
delete process.env.EXA_API_KEY;
delete process.env.SERPAPI_API_KEY;
delete process.env.FIRECRAWL_API_KEY;
delete process.env.GITHUB_TOKEN;

const { ensureDatadir } = await import("../datadir/index.ts");
ensureDatadir();
const { db } = await import("../db/index.ts");
await db.init();
const { repo } = await import("../db/repo.ts");
const {
  loadSearchSettings,
  maskSecret,
  searchConfigView,
  isScrapeProvider,
  isSearchProvider,
  searchProviderRequiresKey,
} = await import("./settings.ts");

after(async () => {
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("defaults to keyless DuckDuckGo with the built-in scraper", async () => {
  const settings = await loadSearchSettings();
  assert.equal(settings.provider, "duckduckgo");
  assert.equal(settings.scrapeProvider, "builtin");
  assert.equal(settings.keys.tavily, null);
});

test("stored settings win and the browser view masks the key", async () => {
  await repo.setSetting("search_provider", "tavily");
  await repo.setSetting("scrape_provider", "firecrawl");
  await repo.setSetting("search_tavily_key", "tvly-dev-1234567890");
  await repo.setSetting("scrape_firecrawl_key", "fc-abcdefghijkl");

  const settings = await loadSearchSettings();
  assert.equal(settings.provider, "tavily");
  assert.equal(settings.scrapeProvider, "firecrawl");
  assert.equal(settings.keys.tavily, "tvly-dev-1234567890");

  const view = await searchConfigView();
  assert.equal(view.provider, "tavily");
  assert.equal(view.scrapeProvider, "firecrawl");
  assert.deepEqual(view.keys.tavily, { set: true, preview: "tvly…7890", source: "stored", envVar: null });
  assert.equal(view.keys.exa.source, null);
  assert.equal(JSON.stringify(view).includes("1234567890"), false);
  assert.equal(JSON.stringify(view).includes("abcdefghijkl"), false);
});

test("an environment key is reported without its value and never previewed", async () => {
  process.env.GITHUB_TOKEN = "ghp_envtoken_do_not_leak";
  try {
    const view = await searchConfigView();
    assert.deepEqual(view.keys.github, { set: true, preview: null, source: "env", envVar: "GITHUB_TOKEN" });
    assert.equal(JSON.stringify(view).includes("ghp_envtoken_do_not_leak"), false);
    assert.equal((await loadSearchSettings()).keys.github, "ghp_envtoken_do_not_leak");
  } finally {
    delete process.env.GITHUB_TOKEN;
  }
});

test("provider guards reject unknown values", () => {
  assert.equal(isSearchProvider("exa"), true);
  assert.equal(isSearchProvider("bing"), false);
  assert.equal(isScrapeProvider("firecrawl"), true);
  assert.equal(isScrapeProvider("builtin"), true);
  assert.equal(isScrapeProvider("puppeteer"), false);
  assert.equal(searchProviderRequiresKey("duckduckgo"), false);
  assert.equal(searchProviderRequiresKey("serpapi"), true);
});

test("maskSecret keeps four characters on each side", () => {
  assert.equal(maskSecret("tvly-dev-1234567890"), "tvly…7890");
  assert.equal(maskSecret("short"), "••••");
});
