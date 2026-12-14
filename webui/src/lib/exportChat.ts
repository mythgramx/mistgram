import type { ExportPayload, MessageView, SessionMeta } from "./types.ts";
import { renderBlock } from "./markdown.ts";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function visible(messages: MessageView[]): MessageView[] {
  return messages.filter((message) => !message.superseded);
}

function safeFilename(title: string): string {
  const clean = title
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/\s+/g, " ")
    .slice(0, 80)
    .trim();
  return clean || "chat";
}

function stamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function attachmentLines(message: MessageView): string {
  if (!message.attachments?.length) return "";
  return `\n\nAttachments:\n${message.attachments.map((a) => `- ${a.name} (${a.path})`).join("\n")}`;
}

function toolMarkdown(message: MessageView): string {
  if (!message.toolCalls?.length) return "";
  return message.toolCalls
    .map((call) => {
      const output = call.output?.trim() ? `\n\n\`\`\`\n${call.output}\n\`\`\`` : "";
      return `\n\nTool: \`${call.name}\`\n\n\`\`\`json\n${call.args}\n\`\`\`${output}`;
    })
    .join("");
}

export function buildMarkdown(session: SessionMeta, messages: MessageView[], providerName?: string | null): string {
  const rows = visible(messages);
  const lines: string[] = [
    `# ${session.title || "New chat"}`,
    "",
    `- Exported: ${formatDate(Date.now())}`,
    `- Created: ${formatDate(session.createdAt)}`,
    `- Updated: ${formatDate(session.updatedAt)}`,
    `- Workspace: ${session.workspace}`,
    `- Provider: ${providerName ?? session.providerId ?? "—"}`,
    `- Model: ${session.modelId ?? "—"}`,
    `- Messages: ${rows.length}`,
    "",
    "---",
    "",
  ];

  for (const message of rows) {
    lines.push(`## ${message.role === "user" ? "You" : "Mistgram"}`, "");
    if (message.reasoning?.trim()) {
      lines.push("<details>", "<summary>Reasoning</summary>", "", message.reasoning.trim(), "", "</details>", "");
    }
    if (message.text.trim()) lines.push(message.text.trim(), "");
    if (message.error) lines.push(`> Error: ${message.error}`, "");
    const tools = toolMarkdown(message);
    if (tools) lines.push(tools.trim(), "");
    const attachments = attachmentLines(message);
    if (attachments) lines.push(attachments.trim(), "");
  }

  return `${lines.join("\n").trim()}\n`;
}

function toolHtml(message: MessageView): string {
  if (!message.toolCalls?.length) return "";
  return message.toolCalls
    .map(
      (call) => `<details class="tool"><summary>Tool · ${escapeHtml(call.name)}</summary>
<pre>${escapeHtml(call.args)}</pre>
${call.output ? `<pre>${escapeHtml(call.output)}</pre>` : ""}</details>`,
    )
    .join("");
}

function messageHtml(message: MessageView): string {
  const reasoning = message.reasoning?.trim()
    ? `<details class="reasoning"><summary>Reasoning</summary><div class="markdown">${renderBlock(message.reasoning)}</div></details>`
    : "";
  const body = `<div class="text markdown">${renderBlock(message.text)}</div>`;
  const attachments = message.attachments?.length
    ? `<ul class="attachments">${message.attachments
        .map((a) => `<li>${escapeHtml(a.name)} <span>${escapeHtml(a.path)}</span></li>`)
        .join("")}</ul>`
    : "";
  return `<article class="message ${message.role}">
<div class="role">${message.role === "user" ? "You" : "Mistgram"}</div>
${reasoning}
${body}
${message.error ? `<div class="error">${escapeHtml(message.error)}</div>` : ""}
${toolHtml(message)}
${attachments}
</article>`;
}

export function buildHtml(
  session: SessionMeta,
  messages: MessageView[],
  providerName?: string | null,
  forPrint = false,
): string {
  const rows = visible(messages);
  const title = session.title || "New chat";
  const meta = [
    `Exported ${formatDate(Date.now())}`,
    `Created ${formatDate(session.createdAt)}`,
    `Workspace ${session.workspace}`,
    `Provider ${providerName ?? session.providerId ?? "—"}`,
    `Model ${session.modelId ?? "—"}`,
  ]
    .map((line) => `<span>${escapeHtml(line)}</span>`)
    .join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0 auto;
    max-width: 820px;
    padding: ${forPrint ? "0" : "48px 28px 80px"};
    font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    color: #111;
    background: #fff;
    line-height: 1.65;
    font-size: 15px;
  }
  h1 { font-size: 28px; line-height: 1.2; margin: 0 0 8px; letter-spacing: -0.02em; }
  .meta { display: flex; flex-wrap: wrap; gap: 6px 16px; color: #666; font-size: 12px; margin-bottom: 28px; }
  .message { border-top: 1px solid #e5e5e5; padding: 22px 0; break-inside: avoid; }
  .role { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em; color: #777; margin-bottom: 10px; }
  .message.user .role { color: #0b6bcb; }
  .text { white-space: pre-wrap; overflow-wrap: anywhere; }
  .markdown { white-space: normal; }
  .markdown pre, pre { background: #f5f5f5; border: 1px solid #e5e5e5; border-radius: 8px; padding: 12px; overflow-x: auto; white-space: pre-wrap; font-size: 12.5px; }
  .markdown code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.92em; }
  .markdown table { border-collapse: collapse; width: 100%; margin: 12px 0; }
  .markdown th, .markdown td { border: 1px solid #ddd; padding: 6px 8px; text-align: left; }
  .markdown blockquote { border-left: 3px solid #ddd; margin: 12px 0; padding-left: 14px; color: #555; }
  details { margin: 10px 0; }
  summary { cursor: pointer; color: #555; font-size: 13px; }
  .error { margin-top: 10px; padding: 8px 10px; border-radius: 6px; background: #fff0ef; color: #a11; font-size: 13px; }
  .attachments { margin: 10px 0 0; padding-left: 18px; color: #555; font-size: 12px; }
  .attachments span { color: #888; font-family: ui-monospace, monospace; }
  .tool pre { margin: 6px 0 0; }
  @media print {
    body { max-width: none; }
    details { break-inside: avoid; }
    .message { break-inside: avoid; }
  }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<div class="meta">${meta}</div>
${rows.map(messageHtml).join("\n")}
</body>
</html>`;
}

export function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadMarkdown(session: SessionMeta, messages: MessageView[], providerName?: string | null) {
  downloadFile(`${safeFilename(session.title)}-${stamp()}.md`, buildMarkdown(session, messages, providerName), "text/markdown;charset=utf-8");
}

export function downloadHtml(session: SessionMeta, messages: MessageView[], providerName?: string | null) {
  downloadFile(`${safeFilename(session.title)}-${stamp()}.html`, buildHtml(session, messages, providerName), "text/html;charset=utf-8");
}

export function downloadChatJson(payload: ExportPayload) {
  downloadFile(
    `${safeFilename(payload.session.title)}-${stamp()}.json`,
    JSON.stringify(payload, null, 2),
    "application/json;charset=utf-8",
  );
}

export function printConversation(session: SessionMeta, messages: MessageView[], providerName?: string | null) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
  document.body.appendChild(frame);
  const win = frame.contentWindow;
  if (!win) {
    frame.remove();
    return;
  }
  const doc = win.document;
  doc.open();
  doc.write(buildHtml(session, messages, providerName, true));
  doc.close();
  window.setTimeout(() => {
    try {
      win.focus();
      win.print();
    } finally {
      window.setTimeout(() => frame.remove(), 1500);
    }
  }, 250);
}
