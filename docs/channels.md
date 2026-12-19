# Channels

Mistgram can be reached from a phone or another app through messaging channels. Each conversation
on a channel becomes a normal Mistgram chat: same agent, same tools, same workspace, same event log.
The channel is only a transport — the run still belongs to the backend, so a phone can close the app
and the answer is delivered when it is ready.

Supported channels:

| Channel | Transport | Public URL needed | Credentials |
| --- | --- | --- | --- |
| Telegram | Bot API long polling | No | Bot token |
| Discord | REST polling (`/channels/{id}/messages`) | No | Bot token + channel ID |
| Slack | Web API polling (`conversations.history`) | No | Bot token + channel ID |
| WhatsApp | Cloud API webhook | Yes, HTTPS | Phone number ID, access token, verify token |
| WeChat | Official Account webhook | Yes | AppID, AppSecret, server token |
| Webchat | Built-in widget page | No (share the URL) | None |

## What a channel does

* **One chat per conversation.** A Telegram chat, Discord channel, Slack channel, WhatsApp number,
  WeChat follower or webchat browser gets its own session. Sessions are visible in the app sidebar
  like any other chat, tagged with the channel that created them.
* **Only the final answer is sent back.** Reasoning and tool rows stay in the app. The channel
  receives the last assistant text, the generated voice clip, and every file the agent attached
  with `attach_files`.
* **A busy agent says so.** If a message arrives while a task is already running, the channel
  answers immediately: the message is queued and will run next, and `/stop` cancels the current
  task. The channel does not start a second concurrent run for the same conversation.
* **Files go both ways.** Files sent on the channel are downloaded, stored under
  `.mistgram/uploads/<sessionId>/`, attached to the user message, and read by the agent with its
  normal file tools. Files the agent attaches, plus generated speech, are uploaded back to the
  channel.
* **Channel sessions hide in-app interactions.** Tools that need the Mistgram UI
  (`ask_question_to_user`, `ask_for_something`, `submit_plan`, artifact/slide/design presenters,
  `embed_url`, connector and MCP connect helpers) are removed from the tool list, and the
  generative-UI prompt is not added. File, shell, search, memory, scheduling and voice tools keep
  working.

## Commands

Send these as a message. They are handled locally and never reach the model.

| Command | Effect |
| --- | --- |
| `/new` | Start a fresh chat (new session) for this conversation |
| `/stop` | Abort the running task |
| `/status` | Session id, model, workspace, title and run state |
| `/files` | List files the agent attached in this chat |
| `/rename <title>` | Rename the current chat |
| `/workspace <absolute path>` | Start a new chat in another folder |
| `/archive` | Archive the chat; the next message starts a new one |
| `/help` | Show the command list |

## Setup

Create a channel on **Channels** in the app (rail button), pick the kind, fill the fields and save.
Mistgram validates the credentials, connects, and shows the webhook or widget URL on the card.
Secrets are write-only: the API returns whether a secret is set, never its value.

### Telegram

1. Talk to [@BotFather](https://t.me/BotFather), send `/newbot`, choose a name and username.
2. Copy the token (`123456789:AAH…`) into **Bot token**.
3. Save. Mistgram calls `getMe` and starts long polling — no port forwarding or public URL.
4. Open the bot and send `/start`. Every chat gets its own session.
5. Recommended: send `/start`, read the `telegram chat <id>` log line, and put the id in
   **Allowed chat IDs**. Without it, anyone who finds the bot can talk to your agent.

Limits: inbound files up to 20 MB; text replies split at 4096 characters. Generated WAV audio is
sent as a document because Telegram voice notes require OGG/OPUS.

### Discord

1. Create an application at [discord.com/developers/applications](https://discord.com/developers/applications),
   add a Bot and copy its token.
2. Enable **Message Content Intent** in the Bot settings.
3. Invite the bot with scopes `bot` and permissions View Channels, Send Messages, Read Message
   History, Attach Files.
4. Enable Discord Developer Mode, right-click the target channel, **Copy Channel ID**.
5. Save the bot token and channel ID in Mistgram.

The bot reads only messages sent after it connected, ignores its own messages and other bots, and
polls one channel. Answers are split at 2000 characters and files are posted as attachments.

### Slack

1. Create an app at [api.slack.com/apps](https://api.slack.com/apps) and add a bot user.
2. Grant bot scopes: `channels:history`, `groups:history`, `im:history`, `mpim:history`,
   `chat:write`, `files:write`, `files:read` (add `channels:read` if you use the channel picker).
3. Install the app to the workspace and copy the **Bot User OAuth Token** (`xoxb-…`).
4. Copy the channel ID (channel details → About → Channel ID) and invite the bot to the channel.
5. Save the token and channel ID in Mistgram.

Mistgram polls `conversations.history` from the moment it connects and posts with
`chat.postMessage`. Files are uploaded through Slack's files v2 API.

### WhatsApp (Cloud API)

1. Create a Meta app of type Business, add the WhatsApp product, and link a test or production
   number.
2. Copy the **Phone number ID** and a **permanent** access token (System User with
   `whatsapp_business_messaging` and `whatsapp_business_management`). The temporary 24-hour token
   works for testing.
3. Choose a long random **verify token**. Optionally add the app secret so every webhook must carry
   a valid `X-Hub-Signature-256` HMAC.
4. Expose the backend over HTTPS (reverse proxy, Cloudflare Tunnel, ngrok, Tailscale Funnel).
5. Save the channel, then paste the callback URL shown on the card —
   `https://<your-host>/api/channels/webhooks/whatsapp/<channel-id>` — into Meta → WhatsApp →
   Configuration → Webhook, enter the same verify token, and subscribe to the `messages` field.
6. Message the number. Each WhatsApp user gets a private session.

Limits: 4096 characters per text message; media is downloaded through the Graph API. Outside a
24-hour customer service window, Meta may require an approved template to start a conversation.

### WeChat (Official Account)

1. Use a verified service account (服务号). The customer service message API is required because an
   agent run takes longer than WeChat's 5-second passive reply window; a personal subscription
   account cannot push asynchronous replies.
2. In the Official Account console → Development → Basic configuration, enable server
   configuration and note the AppID and AppSecret.
3. Expose Mistgram on port 80/443 of a domain you control.
4. Save the channel in Mistgram and paste the URL shown on the card —
   `https://<your-host>/api/channels/webhooks/wechat/<channel-id>` — into the WeChat server URL
   field. Use the same token in both places, choose plaintext (明文) mode, and submit.
5. Follow the account and send a message. Each follower (openid) gets a private session.

WeChat verifies the URL with a signed GET request (`sha1(sort(token, timestamp, nonce))`) and then
posts XML messages. Replies use the customer service message API and are split at 600 characters (safe for multi-byte text).
Images, voice and files are downloaded with the media API; generated WAV files are sent as file
messages because WeChat voice messages require AMR.

### Webchat

1. Create a Webchat channel. There is nothing else to install or register.
2. **Open widget** opens `/api/channels/webchat/<channel-id>/widget`; **Copy link** copies the same
   URL. Share it or embed it:

```html
<iframe
  src="https://<your-host>/api/channels/webchat/<channel-id>/widget"
  title="Mistgram"
  style="width:100%;height:100%;border:0"
  allow="clipboard-write"
></iframe>
```

The widget is one self-contained HTML page with no third-party scripts. It keeps its conversation
id in `localStorage`, polls the channel outbox, shows the final answer and file links, and offers
New chat / Status / Stop / Help chips. The URL is a capability: anyone with it can talk to the
agent, so treat it like a password and delete the channel when it is no longer needed.

## Files and voice

* Inbound: files are downloaded to `.mistgram/uploads/<sessionId>/` and attached to the user
  message. Telegram documents/photos/voice, Discord attachments, Slack files, WhatsApp media,
  WeChat media and webchat multipart uploads are supported. The per-channel upload limit defaults
  to 20 MB and is configurable for webchat.
* Outbound: `attach_files` files and generated speech (`generate_speech` or automatic narration)
  are uploaded to the channel. Each platform has its own limit (Telegram 50 MB upload, Discord
  25 MB, Slack 1 GB, WhatsApp 100 MB, WeChat 10 MB media). Oversized files are skipped with a note
  in the app log rather than failing the answer.
* Channel delivery is idempotent: a `last_delivered_seq` cursor per conversation means a restart,
  a reconnect or a duplicated status event cannot send the same answer twice.

## Security

* Channel credentials live in the SQLite `channels` table and are never returned to the browser.
* Webhook channels verify what they can: WhatsApp HMAC when `appSecret` is set, WeChat signature
  on every request. Use HTTPS and a random secret in the URL.
* The webchat widget URL is an unguessable capability. Disable or delete the channel to revoke it.
* Channel sessions run with the same filesystem and shell access as any other chat. Point a
  channel at a dedicated workspace when it is shared with other people.
* Nothing is exposed publicly by default: Telegram, Discord, Slack and webchat poll from the
  backend. Only WhatsApp and WeChat require an inbound webhook.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/channels` | channels + catalogue + counts + storage path |
| `POST` | `/api/channels` | create `{kind, name, config, workspace?, agent?, enabled?}` |
| `GET` | `/api/channels/:id` | one channel (secrets masked) |
| `PATCH` | `/api/channels/:id` | update name/config/workspace/agent/enabled |
| `DELETE` | `/api/channels/:id` | stop the adapter and delete the channel and its conversations |
| `POST` | `/api/channels/:id/connect` | validate credentials and start the adapter |
| `POST` | `/api/channels/:id/disconnect` | stop the adapter |
| `POST` | `/api/channels/:id/test` | send a test message to the last conversation |
| `GET` | `/api/channels/:id/conversations` | conversation links (session, workspace, last delivered seq) |
| `GET`/`POST` | `/api/channels/webhooks/whatsapp/:id` | Meta verification + inbound messages |
| `GET`/`POST` | `/api/channels/webhooks/wechat/:id` | WeChat verification + inbound XML |
| `GET` | `/api/channels/webchat/:id/widget` | standalone webchat page |
| `POST` | `/api/channels/webchat/:id/messages` | send text and/or multipart `files` |
| `GET` | `/api/channels/webchat/:id/messages?conversationId=&after=` | outbox for the widget |
| `GET` | `/api/channels/webchat/:id/files/:fileId?conversationId=` | download a delivered file |

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Telegram status says `Unauthorized` | wrong bot token | Copy the token again from BotFather |
| Telegram ignores a chat | the chat id is not in **Allowed chat IDs** | Send `/start`, read the `telegram chat <id>` log line, add it |
| Discord receives empty text | Message Content Intent is off | Enable it in the Bot settings and reconnect |
| Slack `not_in_channel` | the bot was not invited | Invite the bot to the channel |
| WhatsApp verification fails | the verify token differs, or the URL is not public HTTPS | Use the same token in Meta and Mistgram; check the tunnel |
| WhatsApp webhook returns 401 | `appSecret` is set but the signature is wrong | Use the raw body for the HMAC, or clear the app secret |
| WeChat says "invalid signature" | token mismatch or wrong URL | Use the same server token and the exact webhook URL |
| WeChat never answers | subscription account, or outside the 48-hour window | Use a verified service account and reply inside the window |
| Webchat file link 404s | the file was pruned or the conversation id is wrong | Keep the widget's `localStorage` entry, or resend the task |
| Answer is sent twice | two backends share one database | Run one backend per `.mistgram` directory |
