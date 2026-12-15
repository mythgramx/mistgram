import { test } from "node:test";
import assert from "node:assert/strict";
import { embedUrlTool } from "./tool.ts";

const ctx = () => ({
  workspace: "/tmp",
  sessionId: "t",
  signal: new AbortController().signal,
  model: {},
});

test("embed_url accepts public https URLs and returns the normalized value", async () => {
  const res: any = await embedUrlTool.execute({ url: "  https://example.com/demo?x=1  " }, ctx());
  assert.equal(res.isError, undefined, res.output);
  assert.match(res.output, /^url=https:\/\/example\.com\/demo\?x=1$/m);
  assert.match(res.output, /browser panel/);
});

test("embed_url accepts localhost and LAN addresses", async () => {
  for (const url of ["http://localhost:3000", "http://127.0.0.1:5173/app", "http://192.168.1.20:8080"]) {
    const res: any = await embedUrlTool.execute({ url }, ctx());
    assert.equal(res.isError, undefined, res.output);
    assert.match(res.output, /local address/);
  }
});

test("embed_url rejects relative and malformed URLs", async () => {
  for (const url of ["example.com", "/dashboard", "not a url"]) {
    const res: any = await embedUrlTool.execute({ url }, ctx());
    assert.equal(res.isError, true);
    assert.match(res.output, /Invalid URL/);
  }
});

test("embed_url rejects non-http protocols", async () => {
  const res: any = await embedUrlTool.execute({ url: "ftp://example.com/file" }, ctx());
  assert.equal(res.isError, true);
  assert.match(res.output, /Unsupported protocol/);
});
