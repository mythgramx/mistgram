import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-channels-"));
process.env.MISTGRAM_ROOT = root;

const { ensureDatadir } = await import("../datadir/index.ts");
const { db } = await import("../db/index.ts");
const store = await import("./store.ts");

ensureDatadir();
await db.init();

after(async () => {
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("a channel can be created, updated and deleted", async () => {
  const channel = await store.createChannel({
    kind: "webchat",
    name: "Phone",
    config: { welcome: "hi" },
    workspace: root,
    agent: null,
  });
  assert.equal(channel.kind, "webchat");
  assert.equal(channel.enabled, true);
  assert.equal(channel.status, "disconnected");

  const updated = await store.updateChannel(channel.id, { name: "Phone chat", enabled: false });
  assert.equal(updated?.name, "Phone chat");
  assert.equal(updated?.enabled, false);

  await store.setChannelStatus(channel.id, "connected", "Widget ready");
  const fetched = await store.getChannel(channel.id);
  assert.equal(fetched?.status, "connected");
  assert.equal(fetched?.statusMessage, "Widget ready");

  assert.deepEqual((await store.listChannels()).map((row) => row.id), [channel.id]);
  await store.deleteChannel(channel.id);
  assert.equal(await store.getChannel(channel.id), null);
});

test("conversation links and delivery cursors persist", async () => {
  const channel = await store.createChannel({ kind: "webchat", name: "Links", config: {} });
  await store.linkConversation({
    channelId: channel.id,
    conversationId: "abc123",
    sessionId: "session-1",
    workspace: root,
  });
  const link = await store.getConversation(channel.id, "abc123");
  assert.equal(link?.sessionId, "session-1");
  assert.equal(link?.workspace, root);
  assert.equal(await store.countConversations(channel.id), 1);

  await store.markDelivered(channel.id, "abc123", 42);
  assert.equal((await store.getConversation(channel.id, "abc123"))?.lastDeliveredSeq, 42);

  await store.linkConversation({
    channelId: channel.id,
    conversationId: "abc123",
    sessionId: "session-2",
    workspace: root,
  });
  const relinked = await store.getConversation(channel.id, "abc123");
  assert.equal(relinked?.sessionId, "session-2");
  // A new session starts its delivery cursor at zero.
  assert.equal(relinked?.lastDeliveredSeq, 0);

  await store.unlinkConversation(channel.id, "abc123");
  assert.equal(await store.getConversation(channel.id, "abc123"), null);
});

test("adapter cursors are stored per channel", async () => {
  const channel = await store.createChannel({ kind: "telegram", name: "Polling", config: {} });
  assert.equal(await store.getChannelState(channel.id, "telegram.offset"), null);
  await store.setChannelState(channel.id, "telegram.offset", "17");
  assert.equal(await store.getChannelState(channel.id, "telegram.offset"), "17");
  await store.setChannelState(channel.id, "telegram.offset", "18");
  assert.equal(await store.getChannelState(channel.id, "telegram.offset"), "18");
});

test("the webchat outbox keeps order and files", async () => {
  const channel = await store.createChannel({ kind: "webchat", name: "Outbox", config: {} });
  const first = await store.appendOutbox({
    channelId: channel.id,
    conversationId: "conv1",
    text: "one",
    files: [],
  });
  const second = await store.appendOutbox({
    channelId: channel.id,
    conversationId: "conv1",
    text: "two",
    files: [{ id: "f1", name: "a.wav", mime: "audio/wav", url: "/f", path: join(root, "a.wav") }],
  });
  assert.equal(first, 1);
  assert.equal(second, 2);
  const all = await store.listOutbox(channel.id, "conv1");
  assert.deepEqual(all.map((row) => row.text), ["one", "two"]);
  assert.equal(all[1].files[0].name, "a.wav");
  const after = await store.listOutbox(channel.id, "conv1", first);
  assert.deepEqual(after.map((row) => row.text), ["two"]);
});
