import test from "node:test";
import assert from "node:assert/strict";
import { buildChannelDelivery } from "./manager.ts";
import { toolSpecs } from "../tools/index.ts";
import type { MessageView } from "../session/events.ts";

function message(patch: Partial<MessageView> & Pick<MessageView, "id" | "role" | "text">): MessageView {
  return {
    done: true,
    createdAt: 1_700_000_000_000,
    ...patch,
  } as MessageView;
}

test("only the final assistant text is delivered", () => {
  const delivery = buildChannelDelivery(
    [
      message({ id: "u1", role: "user", text: "do the thing" }),
      message({ id: "a1", role: "assistant", text: "Working on it…" }),
      message({ id: "a2", role: "assistant", text: "Done: the file is ready." }),
    ],
    0,
  );
  assert.equal(delivery.text, "Done: the file is ready.");
  assert.deepEqual(delivery.files, []);
});

test("superseded answers and earlier turns are ignored", () => {
  const delivery = buildChannelDelivery(
    [
      message({ id: "old", role: "assistant", text: "old answer" }),
      message({ id: "u1", role: "user", text: "again" }),
      message({ id: "a1", role: "assistant", text: "superseded", superseded: true }),
      message({ id: "a2", role: "assistant", text: "new answer" }),
    ],
    1,
  );
  assert.equal(delivery.text, "new answer");
});

test("attached files and generated speech are returned once each", () => {
  const clip = {
    id: "s1",
    mode: "reply" as const,
    url: "/api/voice/audio/s1.wav",
    path: "/tmp/speech_s1.wav",
    text: "hello",
    voice: "en_US-amy",
    durationMs: 1200,
    sizeBytes: 4000,
  };
  const delivery = buildChannelDelivery(
    [
      message({ id: "u1", role: "user", text: "read this aloud and save the report" }),
      message({
        id: "a1",
        role: "assistant",
        text: "Here you go.",
        speech: [clip],
        toolCalls: [
          {
            id: "t1",
            name: "attach_files",
            args: "{}",
            status: "done",
            attachedFiles: [
              { id: "f1", sessionId: "s", name: "report.md", path: "/tmp/report.md", size: 10, mime: "text/markdown", createdAt: 1 },
              { id: "f2", sessionId: "s", name: "report.md", path: "/tmp/report.md", size: 10, mime: "text/markdown", createdAt: 1 },
            ],
          },
        ],
      }),
    ],
    0,
  );
  assert.equal(delivery.text, "Here you go.");
  assert.deepEqual(delivery.files.map((file) => file.path), ["/tmp/speech_s1.wav", "/tmp/report.md"]);
  assert.equal(delivery.files[1].mime, "text/markdown");
});

test("a file-only answer still produces a message", () => {
  const delivery = buildChannelDelivery(
    [
      message({ id: "u1", role: "user", text: "make a file" }),
      message({
        id: "a1",
        role: "assistant",
        text: "",
        toolCalls: [
          {
            id: "t1",
            name: "attach_files",
            args: "{}",
            status: "done",
            attachedFiles: [{ id: "f1", sessionId: "s", name: "out.txt", path: "/tmp/out.txt", size: 2, mime: "text/plain", createdAt: 1 }],
          },
        ],
      }),
    ],
    0,
  );
  assert.equal(delivery.text, "Here is the file.");
  assert.equal(delivery.files.length, 1);
});

test("an aborted run is delivered as a partial answer", () => {
  const delivery = buildChannelDelivery(
    [
      message({ id: "u1", role: "user", text: "long task" }),
      message({ id: "a1", role: "assistant", text: "Half of the work.", aborted: true }),
    ],
    0,
  );
  assert.equal(delivery.text, "Stopped early. Partial answer:\n\nHalf of the work.");
});

test("errors are delivered when the run produced no text", () => {
  const delivery = buildChannelDelivery(
    [
      message({ id: "u1", role: "user", text: "do it" }),
      message({ id: "a1", role: "assistant", text: "", error: "No model configured." }),
    ],
    0,
  );
  assert.match(delivery.text, /No model configured/);
});

test("tool specs for a channel hide in-app tools but keep file and voice delivery", () => {
  const names = toolSpecs({ vision: false }, undefined, null, null, { channel: true }).map((spec) => spec.function.name);
  assert.ok(names.includes("attach_files"));
  assert.ok(names.includes("file_read"));
  assert.ok(names.includes("shall_tool"));
  assert.ok(!names.includes("ask_question_to_user"));
  assert.ok(!names.includes("ask_for_something"));
  assert.ok(!names.includes("submit_plan"));
  assert.ok(!names.includes("show_artifact_to_user"));
  assert.ok(!names.includes("present_slides"));
  assert.ok(!names.includes("embed_url"));
  assert.ok(!names.includes("connect_remote_mcp"));

  const normal = toolSpecs({ vision: false }, undefined, null, null, {}).map((spec) => spec.function.name);
  assert.ok(normal.includes("ask_question_to_user"));
  assert.ok(normal.includes("show_artifact_to_user"));
});
