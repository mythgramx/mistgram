import { test } from "node:test";
import assert from "node:assert/strict";
import { extractPage, markdownToText } from "./extract.ts";

const page = `<!doctype html>
<html lang="en">
<head>
  <title>Fallback title</title>
  <meta name="description" content="A page about agents">
  <meta property="og:site_name" content="Example">
  <meta property="og:image" content="/social.png">
  <link rel="canonical" href="/canonical">
</head>
<body>
  <nav><a href="/nav">Navigation</a></nav>
  <main>
    <h1>Hello <strong>world</strong></h1>
    <p>First paragraph with <a href="/docs">a link</a> and &amp; an entity.</p>
    <ul><li>One</li><li>Two</li></ul>
    <ol><li>First</li><li>Second</li></ol>
    <table>
      <tr><th>Name</th><th>Value</th></tr>
      <tr><td>A</td><td>1</td></tr>
    </table>
    <pre><code>const x = 1;
if (x) { console.log("hi"); }</code></pre>
    <img src="/image.png" alt="Diagram">
  </main>
  <footer>Footer text</footer>
  <script>console.log("nope")</script>
</body>
</html>`;

const extracted = extractPage(page, "https://example.com/start");

test("extractPage reads document metadata", () => {
  assert.equal(extracted.title, "Fallback title");
  assert.equal(extracted.description, "A page about agents");
  assert.equal(extracted.siteName, "Example");
  assert.equal(extracted.language, "en");
  assert.equal(extracted.canonical, "https://example.com/canonical");
  assert.equal(extracted.image, "https://example.com/social.png");
});

test("extractPage renders headings, links, lists, tables and code as Markdown", () => {
  assert.match(extracted.markdown, /# Hello \*\*world\*\*/);
  assert.match(extracted.markdown, /\[a link\]\(https:\/\/example\.com\/docs\)/);
  assert.match(extracted.markdown, /- One/);
  assert.match(extracted.markdown, /1\. First/);
  assert.match(extracted.markdown, /\| Name \| Value \|/);
  assert.match(extracted.markdown, /\| --- \| --- \|/);
  assert.match(extracted.markdown, /```\nconst x = 1;\nif \(x\) \{ console\.log\("hi"\); \}\n```/);
  assert.match(extracted.markdown, /!\[Diagram\]\(https:\/\/example\.com\/image\.png\)/);
});

test("extractPage keeps the main content and drops chrome", () => {
  assert.doesNotMatch(extracted.markdown, /Navigation/);
  assert.doesNotMatch(extracted.markdown, /Footer text/);
  assert.doesNotMatch(extracted.markdown, /nope/);
  assert.match(extracted.text, /First paragraph/);
  assert.doesNotMatch(extracted.text, /^# /m);
});

test("extractPage collects absolute links and images", () => {
  assert.deepEqual(extracted.links, ["https://example.com/docs"]);
  assert.deepEqual(extracted.images, ["https://example.com/image.png"]);
});

test("extractPage falls back to the body when there is no main region", () => {
  const simple = extractPage("<html><body><div><h2>Title</h2><p>Body copy</p></div></body></html>", "https://example.com/");
  assert.equal(simple.title, "");
  assert.equal(simple.siteName, "example.com");
  assert.match(simple.markdown, /## Title/);
  assert.match(simple.markdown, /Body copy/);
});

test("markdownToText removes markup but keeps the words", () => {
  const text = markdownToText("# Title\n\nA [link](https://example.com) and **bold** text.\n\n```\ncode here\n```");
  assert.match(text, /^Title/m);
  assert.match(text, /A link and bold text\./);
  assert.match(text, /code here/);
  assert.doesNotMatch(text, /https:\/\/example\.com/);
});
