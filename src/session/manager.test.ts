import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-session-manager-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../datadir/index.ts");
const { db } = await import("../db/index.ts");
const { repo } = await import("../db/repo.ts");
const { manager } = await import("./manager.ts");
const { newSessionId } = await import("../util/ids.ts");
const { withPendingTail } = await import("./events.ts");
const { ensureAttachedFilesStore } = await import("../attachments/index.ts");

ensureDatadir();
await ensureAttachedFilesStore();
await db.init();

after(async () => {
  await manager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

async function seedSession() {
  const id = newSessionId();
  await repo.createSession({
    id,
    title: "Concurrent load",
    workspace: root,
    providerId: null,
    modelId: null,
    contextWindow: null,
  });
  return id;
}

test("concurrent getOrLoad calls share one AgentSession", async () => {
  const id = await seedSession();
  const [a, b, c] = await Promise.all([manager.getOrLoad(id), manager.getOrLoad(id), manager.getOrLoad(id)]);
  assert.ok(a && b && c);
  assert.equal(a, b);
  assert.equal(b, c);
  assert.equal(await manager.getOrLoad(id), a);
});

test("a run started from one caller is observed by every subscriber", async () => {
  const id = await seedSession();
  const [subscriberSide, runSide] = await Promise.all([manager.getOrLoad(id), manager.getOrLoad(id)]);
  assert.ok(subscriberSide && runSide);
  const seen: string[] = [];
  subscriberSide.subscribe((row) => seen.push(row.type));
  // The agent emits on the instance returned by its own getOrLoad; the SSE stream listens on
  // the one returned by its own. They must be the same object or nothing is ever delivered.
  runSide.pushUserMessage("hello");
  runSide.emit({ type: "message_start", messageId: "msg_test", role: "assistant" });
  runSide.delta("text", "msg_test", "hi");
  runSide.flushDeltas();
  assert.deepEqual(seen, ["user_message", "message_start", "text_delta"]);
});

test("withPendingTail drops rows a concurrent flush already persisted", () => {
  const row = (seq: number, text: string) => ({
    seq,
    type: "text_delta",
    data: JSON.stringify({ type: "text_delta", messageId: "m", text }),
    ts: seq,
  });
  // Nothing persisted yet: the whole RAM tail is the live part of the conversation.
  assert.deepEqual(withPendingTail([], [row(1, "a"), row(2, "b")]).map((r) => r.seq), [1, 2]);
  // Flush committed while the read was in flight: keep only what the read could not see.
  assert.deepEqual(withPendingTail([row(1, "a")], [row(1, "a"), row(2, "b")]).map((r) => r.seq), [1, 2]);
  assert.deepEqual(withPendingTail([row(1, "a"), row(3, "ab")], [row(1, "a"), row(3, "ab")]).map((r) => r.seq), [1, 3]);
});
