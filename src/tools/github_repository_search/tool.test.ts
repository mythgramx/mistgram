import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-github-search-"));
process.env.MISTGRAM_ROOT = root;

let lastAuthorization: string | undefined;

function repositories(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    full_name: `acme/repo-${index + 1}`,
    html_url: `https://github.com/acme/repo-${index + 1}`,
    description: `${"agent tool calling runtime ".repeat(10)}repository ${index + 1}`,
    stargazers_count: 12345 - index,
    forks_count: 678,
    language: "TypeScript",
    license: { spdx_id: "MIT", name: "MIT License" },
    updated_at: "2026-12-01T10:00:00Z",
    archived: false,
    topics: ["agents", "tools"],
  }));
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/search/repositories") {
    if (url.searchParams.get("q") === "forbidden") {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "API rate limit exceeded" }));
      return;
    }
    lastAuthorization = req.headers.authorization;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ total_count: 4321, items: repositories(35) }));
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ message: "not found" }));
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const address = server.address();
if (!address || typeof address === "string") throw new Error("Test server failed to bind");
process.env.MISTGRAM_GITHUB_API_URL = `http://127.0.0.1:${address.port}`;

const { ensureDatadir } = await import("../../datadir/index.ts");
ensureDatadir();
const { db } = await import("../../db/index.ts");
await db.init();
const { repo } = await import("../../db/repo.ts");
const { githubRepositorySearchTool } = await import("./tool.ts");

const ctx = () => ({
  workspace: root,
  sessionId: "githubsearchsession",
  signal: new AbortController().signal,
  model: {},
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("github_repository_search returns at most 30 repositories with links and metadata", async () => {
  const result: any = await githubRepositorySearchTool.execute({ query: "agent runtime" }, ctx());
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /30 of 4,321/);
  assert.match(result.output, /1\. acme\/repo-1 — https:\/\/github\.com\/acme\/repo-1/);
  assert.match(result.output, /\.\.\.\.\.\.\.\.\./);
  assert.match(result.output, /stars 12k/);
  assert.match(result.output, /forks 678/);
  assert.match(result.output, /TypeScript/);
  assert.match(result.output, /MIT/);
  assert.match(result.output, /updated 2026-12-01/);
  assert.doesNotMatch(result.output, /repo-31/);
});

test("github_repository_search sends the configured token", async () => {
  await repo.setSetting("search_github_token", "ghp-test-token");
  const result: any = await githubRepositorySearchTool.execute({ query: "agent runtime" }, ctx());
  assert.equal(result.isError, undefined, result.output);
  assert.equal(lastAuthorization, "Bearer ghp-test-token");
});

test("github_repository_search explains rate limits", async () => {
  const result: any = await githubRepositorySearchTool.execute({ query: "forbidden" }, ctx());
  assert.equal(result.isError, true);
  assert.match(result.output, /GitHub rejected the search \(403\)/);
  assert.match(result.output, /Settings → Search/);
});
