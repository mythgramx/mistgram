import { copyFile, mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ChannelAdapter, ChannelAdapterContext, OutboundMessage } from "../types.ts";
import { appendOutbox } from "../store.ts";
import { datadir } from "../../datadir/index.ts";
import { newId } from "../../util/ids.ts";
import { mimeFor, safeName } from "../util.ts";

/**
 * Built-in webchat adapter.
 *
 * There is no third-party service: the widget served by `/api/channels/webchat/:id/widget` posts
 * messages to Mistgram and polls an outbox. Outbound files are copied into the datadir and served
 * from the same public route, so a phone can download generated audio and attachments.
 */
export class WebchatAdapter implements ChannelAdapter {
  private channelId: string;
  private enabled = false;

  constructor(channelId: string, _config: Record<string, unknown>) {
    this.channelId = channelId;
  }

  async start(context: ChannelAdapterContext): Promise<void> {
    this.enabled = true;
    context.setStatus("connected", "Widget ready");
  }

  async stop(): Promise<void> {
    this.enabled = false;
  }

  async send(message: OutboundMessage): Promise<void> {
    if (!this.enabled) return;
    const directory = join(datadir.channels, "webchat", this.channelId, safeName(message.conversationId, "conversation"));
    const files: { id: string; name: string; mime: string; url: string; path: string }[] = [];
    if (message.files.length) await mkdir(directory, { recursive: true });
    for (const file of message.files) {
      const id = newId("cf");
      const name = safeName(file.name || basename(file.path));
      const target = join(directory, `${id}-${name}`);
      try {
        await copyFile(file.path, target);
      } catch {
        continue;
      }
      files.push({
        id,
        name,
        mime: file.mime || mimeFor(name),
        url: `/api/channels/webchat/${this.channelId}/files/${id}?conversationId=${encodeURIComponent(message.conversationId)}`,
        path: target,
      });
    }
    await appendOutbox({
      channelId: this.channelId,
      conversationId: message.conversationId,
      text: message.text,
      files,
    });
  }
}
