import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasGenerativeUi, splitGenerativeSegments } from "./segments.ts";

describe("splitGenerativeSegments", () => {
  it("keeps plain prose as one text segment", () => {
    const segments = splitGenerativeSegments("Hello there.\n\nSecond paragraph.");
    assert.deepEqual(segments, [{ kind: "text", text: "Hello there.\n\nSecond paragraph." }]);
  });

  it("returns nothing for empty or whitespace-only text", () => {
    assert.deepEqual(splitGenerativeSegments(""), []);
    assert.deepEqual(splitGenerativeSegments("   \n\n "), []);
  });

  it("splits prose, program and trailing prose", () => {
    const text = ["Here is your chart:", "```openui-lang", 'root = Col([Title("Hi")])', "```", "Change the range above."].join("\n");
    assert.deepEqual(splitGenerativeSegments(text), [
      { kind: "text", text: "Here is your chart:" },
      { kind: "ui", code: 'root = Col([Title("Hi")])', closed: true },
      { kind: "text", text: "Change the range above." },
    ]);
  });

  it("marks an unterminated fence as still streaming", () => {
    const text = 'Sure:\n```openui-lang\nroot = Col([Title("Hi")])';
    const segments = splitGenerativeSegments(text);
    assert.equal(segments.length, 2);
    assert.deepEqual(segments[1], { kind: "ui", code: 'root = Col([Title("Hi")])', closed: false });
  });

  it("handles two programs in one message", () => {
    const text = ['```openui-lang', "root = Col([Title(\"A\")])", "```", "Between.", "```openui", 'root = Col([Title("B")])', "```"].join("\n");
    const kinds = splitGenerativeSegments(text).map((segment) => (segment.kind === "ui" ? `ui:${segment.code.includes("A") ? "A" : "B"}` : "text"));
    assert.deepEqual(kinds, ["ui:A", "text", "ui:B"]);
  });

  it("treats an untagged fence with a root statement as a program", () => {
    const text = ["```", 'root = Col([Title("Hi")])', "```"].join("\n");
    assert.deepEqual(splitGenerativeSegments(text), [{ kind: "ui", code: 'root = Col([Title("Hi")])', closed: true }]);
  });

  it("leaves ordinary code fences as prose", () => {
    const text = ["```python", "x = 1", "print(x)", "```"].join("\n");
    const segments = splitGenerativeSegments(text);
    assert.equal(segments.length, 1);
    assert.equal(segments[0]?.kind, "text");
    assert.match((segments[0] as { text: string }).text, /```python\nx = 1/);
  });

  it("leaves openui-js script fences as prose", () => {
    const text = ["```openui-js", "console.log(1)", "```"].join("\n");
    assert.deepEqual(splitGenerativeSegments(text).map((s) => s.kind), ["text"]);
  });

  it("holds back a half-written tag while streaming", () => {
    assert.deepEqual(splitGenerativeSegments("Prose\n```openui-l"), [
      { kind: "text", text: "Prose" },
      { kind: "ui", code: "", closed: false },
    ]);
  });

  it("drops a trailing partial backtick line", () => {
    assert.deepEqual(splitGenerativeSegments("Prose\n``"), [{ kind: "text", text: "Prose" }]);
  });

  it("starts a program after prose on the same line", () => {
    const segments = splitGenerativeSegments('Here you go: ```openui-lang root = Col([Title("Hi")])');
    assert.deepEqual(segments, [
      { kind: "text", text: "Here you go:" },
      { kind: "ui", code: 'root = Col([Title("Hi")])', closed: false },
    ]);
  });

  it("accepts tildes and CRLF line endings", () => {
    const text = 'Text\r\n~~~openui-lang\r\nroot = Col([])\r\n~~~\r\n';
    assert.deepEqual(splitGenerativeSegments(text), [
      { kind: "text", text: "Text" },
      { kind: "ui", code: "root = Col([])", closed: true },
    ]);
  });

  it("keeps indented fences", () => {
    const text = ['  ```openui-lang', '  root = Col([])', "  ```"].join("\n");
    assert.deepEqual(splitGenerativeSegments(text).map((s) => s.kind), ["ui"]);
  });

  it("reports whether a message holds a program", () => {
    assert.equal(hasGenerativeUi('```openui-lang\nroot = Col([])\n```'), true);
    assert.equal(hasGenerativeUi("just words"), false);
    assert.equal(hasGenerativeUi("```openui-lang"), false);
  });
});
