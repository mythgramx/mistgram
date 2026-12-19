export const CHANNEL_KINDS = ["telegram", "whatsapp", "wechat", "discord", "slack", "webchat"] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

export const CHANNEL_STATUSES = ["disconnected", "connecting", "connected", "error"] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];

export interface ChannelRecord {
  id: string;
  kind: ChannelKind;
  name: string;
  enabled: boolean;
  /** Raw configuration, including secrets. Never returned to the browser. */
  config: Record<string, unknown>;
  workspace: string | null;
  agent: string | null;
  providerId: string | null;
  modelId: string | null;
  status: ChannelStatus;
  statusMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ChannelConversation {
  channelId: string;
  conversationId: string;
  sessionId: string;
  workspace: string | null;
  lastDeliveredSeq: number;
  updatedAt: number;
}

export interface InboundFile {
  name: string;
  mime: string;
  data: Buffer;
}

export interface InboundMessage {
  /** Platform conversation key: Telegram chat id, Discord channel id, Slack channel id, WhatsApp wa_id, WeChat openid. */
  conversationId: string;
  userId: string | null;
  userName: string | null;
  text: string;
  files: InboundFile[];
  /** Platform message id, used only for logging/dedupe. */
  messageId?: string;
}

export interface OutboundFile {
  /** Absolute path on this machine. */
  path: string;
  name: string;
  mime: string;
}

export interface OutboundMessage {
  conversationId: string;
  text: string;
  files: OutboundFile[];
}

export interface ChannelAdapterContext {
  channel: ChannelRecord;
  onMessage: (message: InboundMessage) => Promise<void>;
  setStatus: (status: ChannelStatus, message?: string | null) => void;
  signal: AbortSignal;
}

export interface ChannelAdapter {
  /** Validate the credentials and begin receiving messages. Must not block on the receive loop. */
  start(context: ChannelAdapterContext): Promise<void>;
  stop(): Promise<void>;
  send(message: OutboundMessage): Promise<void>;
}

export interface WebhookRequest {
  method: string;
  query: Record<string, string>;
  headers: Record<string, string | string[] | undefined>;
  /** Exact request body. Signatures are computed over these bytes. */
  rawBody: string;
}

export interface WebhookResult {
  status: number;
  body: string;
  contentType?: string;
}

/** Webhook-driven channels (WhatsApp, WeChat) expose this in addition to send(). */
export interface WebhookAdapter extends ChannelAdapter {
  handleWebhook(request: WebhookRequest): Promise<WebhookResult>;
}

export function isWebhookAdapter(adapter: ChannelAdapter): adapter is WebhookAdapter {
  return typeof (adapter as WebhookAdapter).handleWebhook === "function";
}

export interface ChannelField {
  key: string;
  label: string;
  placeholder?: string;
  help?: string;
  secret?: boolean;
  required?: boolean;
  multiline?: boolean;
  defaultValue?: string;
}

export interface ChannelGuideStep {
  title: string;
  body: string;
  link?: string;
}

export interface ChannelCatalogEntry {
  kind: ChannelKind;
  label: string;
  tagline: string;
  /** How messages arrive, shown on the card and in the guide. */
  transport: string;
  docs: string;
  fields: ChannelField[];
  guide: ChannelGuideStep[];
}
