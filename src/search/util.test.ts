import { test } from "node:test";
import assert from "node:assert/strict";
import {
  absoluteUrl,
  cleanText,
  decodeEntities,
  fetchText,
  formatCount,
  hostOf,
  parseAttributes,
  truncateWords,
} from "./util.ts";

test("truncateWords keeps the first words and attaches the marker", () => {
  assert.equal(truncateWords("one two three", 3), "one two three");
  assert.equal(truncateWords("one two three four", 3), "one two three.........");
  assert.equal(truncateWords("  one   two  ", 5), "one two");
});

test("decodeEntities handles named, decimal and hex entities", () => {
  assert.equal(decodeEntities("a &amp; b &lt;c&gt; &#65; &#x42; &nbsp;d"), "a & b <c> A B  d");
  assert.equal(decodeEntities("&unknown;"), "&unknown;");
});

test("parseAttributes lowercases names and decodes values", () => {
  const attrs = parseAttributes('href="/a?x=1&amp;y=2" class="link" hidden');
  assert.equal(attrs.href, "/a?x=1&y=2");
  assert.equal(attrs.class, "link");
  assert.equal(attrs.hidden, "");
});

test("absoluteUrl resolves relative links and rejects unsafe schemes", () => {
  assert.equal(absoluteUrl("/docs", "https://example.com/a/b"), "https://example.com/docs");
  assert.equal(absoluteUrl("https://other.example/x#frag", "https://example.com/"), "https://other.example/x");
  assert.equal(absoluteUrl("javascript:alert(1)", "https://example.com/"), null);
  assert.equal(absoluteUrl("#section", "https://example.com/"), null);
  assert.equal(absoluteUrl("", "https://example.com/"), null);
});

test("hostOf and formatCount format for display", () => {
  assert.equal(hostOf("https://www.example.com/path"), "example.com");
  assert.equal(hostOf("not a url"), "not a url");
  assert.equal(formatCount(999), "999");
  assert.equal(formatCount(1234), "1.2k");
  assert.equal(formatCount(12_345), "12k");
  assert.equal(formatCount(1_234_567), "1.2m");
});

test("cleanText collapses whitespace", () => {
  assert.equal(cleanText("  a\n\tb   c "), "a b c");
});

test("fetchText names the host when a connection fails", async () => {
  await assert.rejects(fetchText("http://127.0.0.1:1/", { timeoutMs: 5000 }), /Could not reach 127\.0\.0\.1:1/);
});
