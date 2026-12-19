import type { ChannelCatalogEntry, ChannelKind } from "./types.ts";

/**
 * Everything the UI needs to configure a channel: the fields, the secrets, and the end-to-end
 * guide. Keeping it on the backend means the form and the validation can never disagree.
 */
export const CHANNEL_CATALOG: Record<ChannelKind, ChannelCatalogEntry> = {
  telegram: {
    kind: "telegram",
    label: "Telegram",
    tagline: "Chat with your agent from the Telegram app on any phone.",
    transport: "Long polling (no public URL needed)",
    docs: "https://core.telegram.org/bots/api",
    fields: [
      {
        key: "botToken",
        label: "Bot token",
        placeholder: "123456789:AAH…",
        help: "BotFather gives you this token when you create the bot.",
        secret: true,
        required: true,
      },
      {
        key: "allowedChats",
        label: "Allowed chat IDs (optional)",
        placeholder: "123456789, -1001234567890",
        help: "Comma-separated chat IDs. Empty means anyone who finds the bot can talk to it. Send /start to the bot and read the Mistgram log to learn a chat ID.",
      },
      {
        key: "welcome",
        label: "Welcome message (optional)",
        placeholder: "Hi! Send a task and I will run it on my machine.",
        multiline: true,
      },
    ],
    guide: [
      {
        title: "Create the bot",
        body: "Open Telegram, talk to @BotFather, send /newbot, choose a name and a username. BotFather replies with a token that looks like 123456789:AAH…",
        link: "https://core.telegram.org/bots#how-do-i-create-a-bot",
      },
      {
        title: "Paste the token",
        body: "Create a Telegram channel in Mistgram, paste the bot token and save. Mistgram validates it with getMe and starts long polling, so no port forwarding or public URL is required.",
      },
      {
        title: "Start chatting",
        body: "Open your bot in Telegram and send /start. Every chat gets its own Mistgram session. Send any text to run a task, attach files with the paperclip, and use /new, /stop, /status or /help.",
      },
      {
        title: "Lock it down (recommended)",
        body: "A bot is reachable by anyone who knows its username. Send /start, copy the chat id from the Mistgram log line \"telegram chat <id>\", and put it in Allowed chat IDs. Other chats are ignored.",
      },
      {
        title: "Limits to know",
        body: "The Bot API downloads files up to 20 MB and sends messages up to 4096 characters (Mistgram splits longer answers). Voice notes are OGG/OPUS; a generated WAV is delivered as an audio file.",
      },
    ],
  },
  whatsapp: {
    kind: "whatsapp",
    label: "WhatsApp",
    tagline: "Use the WhatsApp Cloud API to reach the agent from any phone.",
    transport: "Webhook (needs a public HTTPS URL)",
    docs: "https://developers.facebook.com/docs/whatsapp/cloud-api",
    fields: [
      {
        key: "phoneNumberId",
        label: "Phone number ID",
        placeholder: "123456789012345",
        help: "Meta → WhatsApp → API Setup → the numeric ID under your test or production number.",
        required: true,
      },
      {
        key: "accessToken",
        label: "Access token",
        placeholder: "EAAG…",
        help: "A permanent System User token is recommended; the temporary 24-hour token also works for testing.",
        secret: true,
        required: true,
      },
      {
        key: "verifyToken",
        label: "Webhook verify token",
        placeholder: "choose-a-long-random-string",
        help: "You type the same value into Meta's webhook form. Mistgram echoes it back during verification.",
        secret: true,
        required: true,
      },
      {
        key: "appSecret",
        label: "App secret (optional but recommended)",
        placeholder: "Meta app secret",
        help: "When set, every webhook must carry a valid X-Hub-Signature-256 HMAC.",
        secret: true,
      },
      {
        key: "graphVersion",
        label: "Graph API version",
        placeholder: "v21.0",
        defaultValue: "v21.0",
      },
      {
        key: "welcome",
        label: "Welcome message (optional)",
        placeholder: "Hi! Send a task and I will run it.",
        multiline: true,
      },
    ],
    guide: [
      {
        title: "Create a Meta app",
        body: "In developers.facebook.com create an app of type Business, add the WhatsApp product, and link a test number or your own number.",
        link: "https://developers.facebook.com/docs/whatsapp/cloud-api/get-started",
      },
      {
        title: "Copy the phone number ID and token",
        body: "On WhatsApp → API Setup copy the Phone number ID and the access token. For production, create a System User with whatsapp_business_messaging and whatsapp_business_management permissions and use its permanent token.",
      },
      {
        title: "Expose Mistgram over HTTPS",
        body: "Meta must reach your machine. Use a reverse proxy or tunnel (Cloudflare Tunnel, ngrok, Tailscale Funnel) that forwards to the Mistgram backend on port 1000. The public URL must be HTTPS.",
      },
      {
        title: "Register the webhook",
        body: "Save the channel in Mistgram first: the card shows the exact callback URL, https://<your-host>/api/channels/webhooks/whatsapp/<channel-id>. Paste it into Meta → WhatsApp → Configuration → Webhook, enter the same verify token, and subscribe to the messages field.",
      },
      {
        title: "Send a test message",
        body: "Use the test number's recipient list (Meta only allows verified recipients in development) or message your production number. Every WhatsApp user gets a private Mistgram session; /new, /stop, /status and /help work like everywhere else.",
      },
      {
        title: "Limits to know",
        body: "Text messages are limited to 4096 characters. Media is downloaded through the Graph API (images, documents, audio, voice). Outside a 24-hour customer service window you may need an approved template to start a conversation.",
      },
    ],
  },
  wechat: {
    kind: "wechat",
    label: "WeChat",
    tagline: "Connect a WeChat Official Account for mobile access in China.",
    transport: "Webhook (needs a public URL and a verified account)",
    docs: "https://developers.weixin.qq.com/doc/offiaccount/Message_Management/Receiving_standard_messages.html",
    fields: [
      {
        key: "appId",
        label: "AppID",
        placeholder: "wx1234567890abcdef",
        help: "Official Account → Development → Basic configuration.",
        required: true,
      },
      {
        key: "appSecret",
        label: "AppSecret",
        placeholder: "App secret",
        secret: true,
        required: true,
      },
      {
        key: "token",
        label: "Server token",
        placeholder: "the token you type into WeChat",
        help: "Used to verify the signature of every incoming message.",
        secret: true,
        required: true,
      },
      {
        key: "welcome",
        label: "Welcome message (optional)",
        placeholder: "Hi! Send a task and I will run it.",
        multiline: true,
      },
    ],
    guide: [
      {
        title: "Use a verified Official Account",
        body: "WeChat's customer service message API (needed because an agent run takes longer than the 5-second passive reply window) requires a verified service account (服务号). A personal subscription account (订阅号) cannot push asynchronous replies.",
        link: "https://developers.weixin.qq.com/doc/offiaccount/Getting_Started/Overview.html",
      },
      {
        title: "Enable server configuration",
        body: "In the Official Account console open Development → Basic configuration, enable the server configuration, and note the AppID and AppSecret.",
      },
      {
        title: "Expose Mistgram over HTTPS",
        body: "WeChat only calls port 80 or 443 on a domain you control. Point a reverse proxy or tunnel at Mistgram's backend on port 1000 and use an HTTPS URL.",
      },
      {
        title: "Fill the webhook",
        body: "Save the channel in Mistgram, then paste the URL it shows, https://<your-host>/api/channels/webhooks/wechat/<channel-id>, into the WeChat server URL field. Enter the same token in both places, choose the plaintext (明文) message mode, and submit.",
      },
      {
        title: "Follow the account and chat",
        body: "WeChat verifies the URL with a GET request signed with token+timestamp+nonce. After that, messages arrive as XML; each follower (openid) gets a private Mistgram session. Replies are delivered with the customer service message API inside the 48-hour window.",
      },
      {
        title: "Limits to know",
        body: "Plaintext mode only (no AES message encryption). Text replies are split at 600 characters (safe for multi-byte text). Images, voice and files are downloaded with the media API; generated WAV files are sent as file messages because WeChat voice messages require AMR.",
      },
    ],
  },
  discord: {
    kind: "discord",
    label: "Discord",
    tagline: "Run the agent from a Discord channel or DM.",
    transport: "REST polling with a bot token",
    docs: "https://discord.com/developers/docs/resources/message",
    fields: [
      {
        key: "botToken",
        label: "Bot token",
        placeholder: "MTA…",
        help: "Developer Portal → your application → Bot → Reset Token.",
        secret: true,
        required: true,
      },
      {
        key: "channelId",
        label: "Channel ID",
        placeholder: "123456789012345678",
        help: "Right-click the channel in Discord with Developer Mode enabled → Copy Channel ID. For a DM, use the DM channel ID.",
        required: true,
      },
      {
        key: "welcome",
        label: "Welcome message (optional)",
        placeholder: "Hi! Send a task and I will run it.",
        multiline: true,
      },
    ],
    guide: [
      {
        title: "Create the application and bot",
        body: "Open discord.com/developers/applications, create an application, add a Bot, and copy its token.",
        link: "https://discord.com/developers/docs/getting-started",
      },
      {
        title: "Invite the bot",
        body: "OAuth2 → URL Generator: scopes bot, permissions View Channels, Send Messages, Read Message History, Attach Files. Open the generated URL and add the bot to your server.",
      },
      {
        title: "Enable Message Content",
        body: "In the Bot settings enable the Message Content Intent. Without it the bot receives empty message content and cannot read your tasks.",
      },
      {
        title: "Copy the channel ID",
        body: "In Discord enable Settings → Advanced → Developer Mode, right-click the target channel, and copy its ID. Paste it with the bot token in Mistgram.",
      },
      {
        title: "Chat",
        body: "Messages in that channel become Mistgram sessions. The bot only reads messages sent after it connected, ignores other bots and its own messages, and posts the final answer plus any generated files back to the channel.",
      },
      {
        title: "Limits to know",
        body: "Discord messages are limited to 2000 characters (Mistgram splits them). Rate limits are honoured with the retry_after value. Attachments up to 25 MB are downloaded.",
      },
    ],
  },
  slack: {
    kind: "slack",
    label: "Slack",
    tagline: "Talk to the agent in a Slack channel or DM.",
    transport: "Web API polling with a bot token",
    docs: "https://api.slack.com/methods",
    fields: [
      {
        key: "botToken",
        label: "Bot token",
        placeholder: "xoxb-…",
        help: "OAuth & Permissions → Bot User OAuth Token.",
        secret: true,
        required: true,
      },
      {
        key: "channelId",
        label: "Channel ID",
        placeholder: "C0123456789",
        help: "Open the channel in Slack, copy the ID from the URL (the part starting with C), or use the channel name with #.",
        required: true,
      },
      {
        key: "welcome",
        label: "Welcome message (optional)",
        placeholder: "Hi! Send a task and I will run it.",
        multiline: true,
      },
    ],
    guide: [
      {
        title: "Create a Slack app",
        body: "Open api.slack.com/apps → Create New App → From scratch, pick your workspace.",
        link: "https://api.slack.com/start/quickstart",
      },
      {
        title: "Add bot scopes",
        body: "OAuth & Permissions → Bot Token Scopes: channels:history, groups:history, im:history, chat:write, files:write, and users:read for names. Install the app and copy the Bot User OAuth Token.",
      },
      {
        title: "Invite the bot",
        body: "In Slack open the target channel and run /invite @your-bot. The bot can only read channels it has joined.",
      },
      {
        title: "Copy the channel ID",
        body: "The channel ID is in the channel URL, for example https://app.slack.com/client/T…/C0123456789. Paste it with the token in Mistgram.",
      },
      {
        title: "Chat",
        body: "Messages sent after the channel connected become Mistgram sessions. The bot ignores its own messages and other bots. Answers and generated files are posted back with chat.postMessage and the files v2 upload API.",
      },
      {
        title: "Limits to know",
        body: "Slack text blocks are split at 3500 characters. File uploads use files.getUploadURLExternal + files.completeUploadExternal, so files:write is required. A 429 is retried with Retry-After.",
      },
    ],
  },
  webchat: {
    kind: "webchat",
    label: "Webchat",
    tagline: "A ready-to-share chat page for phones, with no third-party account.",
    transport: "Built into Mistgram (public widget URL)",
    docs: "https://github.com/mythgram-ai/mythgram",
    fields: [
      {
        key: "welcome",
        label: "Welcome message",
        placeholder: "Hi! Send a task and I will run it on this machine.",
        multiline: true,
        defaultValue: "Hi! Send a task and I will run it on this machine.",
      },
      {
        key: "maxUploadMb",
        label: "Max upload size (MB)",
        placeholder: "20",
        defaultValue: "20",
      },
    ],
    guide: [
      {
        title: "Create the webchat channel",
        body: "Add a Webchat channel and save it. Mistgram immediately exposes a mobile-friendly chat page; no account, token or public URL is required.",
      },
      {
        title: "Share the link",
        body: "Open or copy the widget URL from the channel card: /api/channels/webchat/<channel-id>/widget. Anyone with the link can chat, so treat the channel ID as a secret and disable or delete the channel when you are done.",
      },
      {
        title: "Embed it in a site",
        body: "Use the iframe snippet on the card inside any page. The page stores its conversation id in the browser, so a refresh keeps the same Mistgram session.",
      },
      {
        title: "Files and voice",
        body: "The widget supports file attachments and shows generated voice clips and attached files as download links. Answers are delivered when the run finishes, not token by token.",
      },
      {
        title: "Expose it safely",
        body: "By default the widget is served by the same backend as the app, so it works on localhost and through a tunnel. Put it behind your own reverse-proxy auth if the host is public.",
      },
    ],
  },
};

export function catalogList(): ChannelCatalogEntry[] {
  return Object.values(CHANNEL_CATALOG);
}

export function catalogEntry(kind: ChannelKind): ChannelCatalogEntry {
  return CHANNEL_CATALOG[kind];
}

/** Missing required fields for a channel configuration. */
export function missingChannelFields(kind: ChannelKind, config: Record<string, unknown>): string[] {
  return catalogEntry(kind)
    .fields.filter((field) => field.required)
    .filter((field) => {
      const value = config[field.key];
      return typeof value !== "string" || !value.trim();
    })
    .map((field) => field.label);
}
