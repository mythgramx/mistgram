import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChannelAdapterContext, ChannelRecord, InboundMessage } from "../types.ts";

const root = await mkdtemp(join(tmpdir(), "mist-channel-adapters-"));
process.env.MISTGRAM_ROOT = root;
const { ensureDatadir } = await import("../../datadir/index.ts");
const { db } = await import("../../db/index.ts");
const store = await import("../store.ts");
const { TelegramAdapter } = await import("./telegram.ts");
const { DiscordAdapter } = await import("./discord.ts");
const { SlackAdapter } = await import("./slack.ts");
const { WhatsAppAdapter } = await import("./whatsapp.ts");
const { WeChatAdapter } = await import("./wechat.ts");

ensureDatadir();
await db.init();

after(async () => {
  await db.close();
  await rm(root, { recursive: true, force: true });
});

interface FakeServer {
  url: string;
  close: () => Promise<void>;
  requests: { method: string; path: string; body: string }[];
}

function startServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void | Promise<void>,
): Promise<FakeServer> {
  const requests: FakeServer["requests"] = [];
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        requests.push({ method: req.method ?? "GET", path: req.url ?? "/", body });
        void Promise.resolve(handler(req, res, body)).catch(() => {
          res.statusCode = 500;
          res.end("error");
        });
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

function channel(kind: ChannelRecord["kind"], config: Record<string, unknown>): ChannelRecord {
  return {
    id: "ch1",
    kind,
    name: kind,
    enabled: true,
    config,
    workspace: null,
    agent: null,
    providerId: null,
    modelId: null,
    status: "disconnected",
    statusMessage: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

function context(
  record: ChannelRecord,
  onMessage: (message: InboundMessage) => Promise<void>,
  controller: AbortController,
  statuses: { status: string; message?: string | null }[] = [],
): ChannelAdapterContext {
  return {
    channel: record,
    signal: controller.signal,
    onMessage,
    setStatus: (status, message) => statuses.push({ status, message }),
  };
}

function nextMessage(): { promise: Promise<InboundMessage>; resolve: (message: InboundMessage) => void } {
  let resolve!: (message: InboundMessage) => void;
  const promise = new Promise<InboundMessage>((done) => (resolve = done));
  return { promise, resolve };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function json(res: ServerResponse, value: unknown, status = 200): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(value));
}

test("telegram validates, receives text and documents, and sends text", async () => {
  let polls = 0;
  const server = await startServer(async (req, res) => {
    const path = req.url ?? "";
    if (path.endsWith("/getMe")) return json(res, { ok: true, result: { id: 1, is_bot: true, username: "mist_bot" } });
    if (path.endsWith("/getFile")) return json(res, { ok: true, result: { file_path: "docs/a.txt", file_size: 3 } });
    if (path.includes("/file/botTOKEN/docs/a.txt")) {
      res.statusCode = 200;
      res.setHeader("content-type", "text/plain");
      res.end("abc");
      return;
    }
    if (path.endsWith("/getUpdates")) {
      polls += 1;
      if (polls === 1) {
        return json(res, {
          ok: true,
          result: [
            {
              update_id: 5,
              message: {
                message_id: 9,
                from: { id: 42, is_bot: false, username: "sam" },
                chat: { id: 42, type: "private" },
                caption: "read this",
                document: { file_id: "f1", file_name: "a.txt", mime_type: "text/plain" },
              },
            },
          ],
        });
      }
      await delay(100);
      return json(res, { ok: true, result: [] });
    }
    if (path.endsWith("/sendMessage")) return json(res, { ok: true, result: { message_id: 1 } });
    json(res, { ok: false, description: `unexpected ${path}` }, 404);
  });

  process.env.MISTGRAM_TELEGRAM_API = server.url;
  const adapter = new TelegramAdapter({ botToken: "TOKEN" });
  const controller = new AbortController();
  const statuses: { status: string; message?: string | null }[] = [];
  const inbound = nextMessage();
  await adapter.start(context(channel("telegram", { botToken: "TOKEN" }), async (message) => inbound.resolve(message), controller, statuses));

  const message = await inbound.promise;
  assert.equal(message.conversationId, "42");
  assert.equal(message.userName, "sam");
  assert.equal(message.text, "read this");
  assert.equal(message.files.length, 1);
  assert.equal(message.files[0].name, "a.txt");
  assert.equal(message.files[0].data.toString("utf8"), "abc");
  assert.ok(statuses.some((entry) => entry.status === "connected" && entry.message === "@mist_bot"));

  await adapter.send({ conversationId: "42", text: "hello back", files: [] });
  const sent = server.requests.find((request) => request.path.endsWith("/sendMessage"));
  assert.ok(sent);
  assert.match(sent.body, /hello back/);

  await adapter.stop();
  controller.abort();
  await server.close();
});

test("discord polls one channel and posts the answer", async () => {
  let polls = 0;
  const server = await startServer(async (req, res) => {
    const path = req.url ?? "";
    if (path === "/users/@me") return json(res, { id: "1", username: "mist" });
    if (path.startsWith("/channels/C1/messages") && path.includes("limit=1")) return json(res, []);
    if (path.startsWith("/channels/C1/messages") && req.method === "GET") {
      polls += 1;
      if (polls === 1) {
        return json(res, [
          { id: "10", content: "hi there", author: { id: "u1", username: "sam", bot: false }, attachments: [] },
        ]);
      }
      await delay(100);
      return json(res, []);
    }
    if (path === "/channels/C1/messages" && req.method === "POST") {
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end("{}");
      return;
    }
    json(res, {}, 404);
  });

  process.env.MISTGRAM_DISCORD_API = server.url;
  const adapter = new DiscordAdapter({ botToken: "TOKEN", channelId: "C1" });
  const controller = new AbortController();
  const inbound = nextMessage();
  await adapter.start(context(channel("discord", { botToken: "TOKEN", channelId: "C1" }), async (message) => inbound.resolve(message), controller));
  const message = await inbound.promise;
  assert.equal(message.conversationId, "C1");
  assert.equal(message.text, "hi there");

  await adapter.send({ conversationId: "C1", text: "answer", files: [] });
  const sent = server.requests.find((request) => request.method === "POST" && request.path === "/channels/C1/messages");
  assert.ok(sent);
  assert.match(sent.body, /answer/);
  assert.match(sent.body, /allowed_mentions/);

  await adapter.stop();
  controller.abort();
  await server.close();
});

test("slack polls history and posts with the bot token", async () => {
  let polls = 0;
  const server = await startServer(async (req, res) => {
    const path = req.url ?? "";
    if (path === "/auth.test") return json(res, { ok: true, user_id: "U1" });
    if (path === "/conversations.history") {
      polls += 1;
      if (polls === 1) {
        return json(res, { ok: true, messages: [{ ts: "1700000000.000100", text: "hi", user: "U2" }] });
      }
      await delay(100);
      return json(res, { ok: true, messages: [] });
    }
    if (path === "/chat.postMessage") return json(res, { ok: true });
    json(res, { ok: false, error: "unexpected" }, 404);
  });

  process.env.MISTGRAM_SLACK_API = server.url;
  const adapter = new SlackAdapter({ botToken: "xoxb-test", channelId: "C1" });
  const controller = new AbortController();
  const inbound = nextMessage();
  await adapter.start(context(channel("slack", { botToken: "xoxb-test", channelId: "C1" }), async (message) => inbound.resolve(message), controller));
  const message = await inbound.promise;
  assert.equal(message.text, "hi");

  await adapter.send({ conversationId: "C1", text: "answer", files: [] });
  const sent = server.requests.find((request) => request.path === "/chat.postMessage");
  assert.ok(sent);
  assert.match(sent.body, /answer/);
  assert.match(String(server.requests.find((request) => request.path === "/chat.postMessage")?.body), /C1/);

  await adapter.stop();
  controller.abort();
  await server.close();
});

test("whatsapp verifies the webhook, parses a text message and sends", async () => {
  const server = await startServer(async (req, res) => {
    const path = req.url ?? "";
    if (path.startsWith("/v21.0/PHONE")) {
      if (req.method === "GET") return json(res, { display_phone_number: "+15550001", verified_name: "Mistgram" });
      return json(res, { messages: [{ id: "wamid.1" }] });
    }
    json(res, {}, 404);
  });
  process.env.MISTGRAM_WHATSAPP_API = server.url;
  const adapter = new WhatsAppAdapter({
    phoneNumberId: "PHONE",
    accessToken: "TOKEN",
    verifyToken: "verify-me",
    graphVersion: "v21.0",
  });
  const controller = new AbortController();
  const inbound = nextMessage();
  await adapter.start(
    context(channel("whatsapp", { phoneNumberId: "PHONE" }), async (message) => inbound.resolve(message), controller),
  );

  const verify = await adapter.handleWebhook({
    method: "GET",
    query: { "hub.mode": "subscribe", "hub.verify_token": "verify-me", "hub.challenge": "challenge" },
    headers: {},
    rawBody: "",
  });
  assert.equal(verify.status, 200);
  assert.equal(verify.body, "challenge");

  const wrong = await adapter.handleWebhook({
    method: "GET",
    query: { "hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "x" },
    headers: {},
    rawBody: "",
  });
  assert.equal(wrong.status, 403);

  const payload = {
    entry: [
      {
        changes: [
          {
            value: {
              messages: [{ id: "wamid.1", from: "15551234567", type: "text", text: { body: "hello" } }],
              contacts: [{ profile: { name: "Sam" } }],
            },
          },
        ],
      },
    ],
  };
  const accepted = await adapter.handleWebhook({
    method: "POST",
    query: {},
    headers: {},
    rawBody: JSON.stringify(payload),
  });
  assert.equal(accepted.status, 200);
  const message = await inbound.promise;
  assert.equal(message.conversationId, "15551234567");
  assert.equal(message.text, "hello");
  assert.equal(message.userName, "Sam");

  await adapter.send({ conversationId: "15551234567", text: "answer", files: [] });
  const sent = server.requests.find((request) => request.method === "POST" && request.path.startsWith("/v21.0/PHONE/messages"));
  assert.ok(sent);
  assert.match(sent.body, /answer/);

  await adapter.stop();
  controller.abort();
  await server.close();
});

test("whatsapp rejects a bad signature when an app secret is configured", async () => {
  const adapter = new WhatsAppAdapter({
    phoneNumberId: "PHONE",
    accessToken: "TOKEN",
    verifyToken: "verify",
    appSecret: "secret",
  });
  const body = JSON.stringify({ entry: [] });
  const bad = await adapter.handleWebhook({
    method: "POST",
    query: {},
    headers: { "x-hub-signature-256": "sha256=deadbeef" },
    rawBody: body,
  });
  assert.equal(bad.status, 401);
  const signature = `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`;
  const good = await adapter.handleWebhook({
    method: "POST",
    query: {},
    headers: { "x-hub-signature-256": signature },
    rawBody: body,
  });
  assert.equal(good.status, 200);
});

test("wechat verifies the signature, parses XML and sends with the customer service API", async () => {
  const server = await startServer(async (req, res) => {
    const path = req.url ?? "";
    if (path.startsWith("/cgi-bin/token")) return json(res, { access_token: "TOKEN123", expires_in: 7200 });
    if (path.startsWith("/cgi-bin/message/custom/send")) return json(res, { errcode: 0 });
    json(res, {}, 404);
  });
  process.env.MISTGRAM_WECHAT_API = server.url;
  const adapter = new WeChatAdapter({ appId: "wx", appSecret: "secret", token: "server-token" });
  const controller = new AbortController();
  const inbound = nextMessage();
  await adapter.start(context(channel("wechat", { appId: "wx" }), async (message) => inbound.resolve(message), controller));

  const timestamp = "1700000000";
  const nonce = "12345";
  const signature = (await import("../util.ts")).sha1Hex(["server-token", timestamp, nonce].sort().join(""));
  const verify = await adapter.handleWebhook({
    method: "GET",
    query: { signature, timestamp, nonce, echostr: "echo" },
    headers: {},
    rawBody: "",
  });
  assert.equal(verify.status, 200);
  assert.equal(verify.body, "echo");

  const xml = `<xml><ToUserName><![CDATA[gh]]></ToUserName><FromUserName><![CDATA[openid-1]]></FromUserName><CreateTime>1700000000</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[hello]]></Content><MsgId>777</MsgId></xml>`;
  const accepted = await adapter.handleWebhook({
    method: "POST",
    query: { signature, timestamp, nonce },
    headers: {},
    rawBody: xml,
  });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body, "success");
  const message = await inbound.promise;
  assert.equal(message.conversationId, "openid-1");
  assert.equal(message.text, "hello");

  await adapter.send({ conversationId: "openid-1", text: "answer", files: [] });
  const sent = server.requests.find((request) => request.path.startsWith("/cgi-bin/message/custom/send"));
  assert.ok(sent);
  assert.match(sent.body, /answer/);

  const bad = await adapter.handleWebhook({
    method: "GET",
    query: { signature: "bad", timestamp, nonce, echostr: "echo" },
    headers: {},
    rawBody: "",
  });
  assert.equal(bad.status, 401);

  await adapter.stop();
  controller.abort();
  await server.close();
});
