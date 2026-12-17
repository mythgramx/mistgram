import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createParser } from "@openuidev/react-lang";
import { library } from "./library.ts";

/**
 * One program that instantiates every component in the library, so a component the renderer
 * cannot actually build (bad props, missing schema, dropped from the prompt) fails here
 * instead of in a chat. The second test keeps it honest when the library grows.
 */
const SMOKE = `root = Col([title, intro, kpis, box, grid, carousel, popoverCard, divider, spacerRow, textRow, listCard, proseCard, codeCard, mathCard, actionRow, formCard, mediaCard, tableCard, chartCard, playCard, drawCard, htmlCard, mapCard], 3)
$name = "Ada"
$amount = 1200
$rate = 4.5
$plan = "Team"
$mode = "A"
$agree = true
$date = "2026-01-01"
$left = 60
$note = "a note"
$choice = "A"
$count = 0
title = Title("Every component", "lg")
intro = Text("One page that instantiates the whole library.")
kpis = Grid([Card([Caption("Total"), Title(@Format($amount, "currency", 0, "USD"), "2xl")]), Card([Caption("Plan"), Title($plan, "2xl")])], 2, 160, 3)
box = Box([Badge("info", "info", "info"), Badge("ok", "success"), Badge("warn", "warning"), Badge("bad", "danger"), Badge("new", "purple"), Badge("hot", "pink"), Badge("plain")], "row", 2, 3, "surface", "md", true)
grid = Grid([Card([Text("grid")], "soft"), Card([Text("grid")], "soft"), Card([Text("grid")], "soft")], 3, 120, 2)
carousel = Carousel([Card([Text("one")]), Card([Text("two")]), Card([Text("three")])], 180, 2)
popoverCard = Card([Row([Text("Definition"), Popover("What is this?", Text("A small panel of detail."))], 2)])
divider = Divider()
spacerRow = Row([Text("left"), Spacer(), Text("right")], 2, "center", "between")
textRow = Row([Label("Label"), Caption("caption", "muted"), Text("medium", "sm", "ink", "medium"), Text("italic", "sm", null, null, true), Text("struck", "sm", null, null, false, true), Link("docs", "https://example.com"), Icon("map-pin", "sm")], 2, "center")
listCard = Card([List([ListItem("First", "with a description"), "Second", ListItem("Third", null, "09:00")], "number", true)])
proseCard = Card([Markdown("### Markdown\n- one\n- two\n\n**bold** and a list."), Quote("Quoted line", "Source")])
codeCard = Card([Code("const answer = 42;", "ts")])
mathCard = Card([Math("E = mc^2"), Text([Math("a^2 + b^2 = c^2", true), Text(" in a row")])])
actionRow = Row([Button("Solid", @ToAssistant("Solid"), "solid", "primary", "md", "check"), Button("Outline", @OpenUrl("https://example.com"), "outline"), Button("Soft", @CopyToClipboard("copied"), "soft"), Button("Ghost", @ToAssistant("Ghost"), "ghost", "danger", "sm"), Button("Disabled", null, "solid", null, "md", null, true), IconButton("plus", @ToAssistant("Icon button"), "Add", "outline"), Pressable([Text("Pressable tile")], @ToAssistant("Pressed the tile"), false, 2, "surface", "md")], 2, "center", "start", true)
formCard = Card([Form([Input($name, "Name", "text", "Your name"), Input($amount, "Amount", "number"), TextArea($note, "Note", "Say something", 3), Select($plan, ["Free", "Team", "Enterprise"], "Plan"), SegmentedControl($mode, ["A", "B"], true), Slider($rate, 0, 10, 0.5, "Rate", "%", [{value: 0, label: "0"}, {value: 10, label: "10"}]), Checkbox($agree, "I agree"), RadioGroup($choice, [{value: "A", label: "Alpha", description: "first"}, {value: "B", label: "Beta"}], "Pick one", "cards"), DatePicker($date, "Start", "2025-01-01", "2027-01-01"), Timer($left, "Countdown"), Button("Send it")])], "soft")
mediaCard = Card([Image("https://picsum.photos/seed/genui/480/240", "Sample photo"), YouTube("dQw4w9WgXcQ", "A video")])
tableCard = Card([Table(["Name", "Seats", "Price"], [["Free", 1, "$0"], ["Team", 10, "$10"], ["Enterprise", 100, "$99"]])])
chartCard = Card([Chart("bar", [{m: "Jan", v: 3}, {m: "Feb", v: 5}, {m: "Mar", v: 2}], "m", ["v"], null, false, 180)])
playCard = Grid([Flashcard("Front", "Back", "Hint"), Celebration($count == 0)], 2, 160, 2)
drawCard = Card([Svg([Circle(20, 20, 10, "info"), Ellipse(60, 20, 12, 8, "success"), Rect(90, 10, 20, 20, "warning", null, 0, null, 3), Line(10, 50, 110, 50, "muted", 1), Path("M10 70 L30 60 L50 80", null, "ink", 2), Polyline("60,70 70,60 80,75", null, "purple", 2), Polygon("90,80 110,80 100,65", "pink"), G([Circle(130, 70, 6, "danger"), SvgText("G", 130, 88, 8, "muted", "middle")], "translate(0 0)", 1), SvgText("label", 60, 95, 8, "muted", "middle")], "0 0 150 100", "Drawing", "100%", 160)])
htmlCard = Card([HtmlView("<p style='color:#ededed'>Hello from an iframe</p>", 80, "HTML view")])
mapCard = Card([Map(48.8584, 2.2945, "Eiffel Tower", 2, 200)])`;

describe("generative UI library", () => {
  it("parses a program that uses every component", () => {
    const parser = createParser(library.toJSONSchema());
    const result = parser.parse(SMOKE);
    assert.deepEqual(
      result.meta.errors.map((error) => `${error.code}: ${error.message}`),
      [],
    );
    assert.deepEqual(result.meta.unresolved, []);
    assert.deepEqual(result.meta.orphaned, []);
    assert.ok(result.root, "the program has a root component");
  });

  it("uses every component the library exposes", () => {
    const missing = Object.keys(library.components).filter(
      (name) => !new RegExp(`\\b${name}\\s*\\(`).test(SMOKE),
    );
    assert.deepEqual(missing, [], "add the new component to the smoke program");
  });

  it("teaches every component in the generated prompt", () => {
    const prompt = library.prompt({ inlineMode: true, toolCalls: false, bindings: true, builtinFunctions: true });
    const missing = Object.keys(library.components).filter((name) => !prompt.includes(`${name}(`));
    assert.deepEqual(missing, []);
  });
});
