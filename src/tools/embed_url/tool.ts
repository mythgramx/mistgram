import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";

export const schema = z.object({
  url: z
    .string()
    .min(1)
    .describe(
      "Absolute http:// or https:// URL to preview: a public website, web app, stream, image or document, or a local dev server such as http://localhost:3000.",
    ),
});

const LOCAL_HOSTS = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/i;

/** Localhost and LAN addresses are allowed — they are the common case for a dev server preview. */
function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return LOCAL_HOSTS.test(host) || host.endsWith(".localhost") || host.endsWith(".local");
}

export const embedUrlTool = defineTool({
  name: "embed_url",
  description:
    "Embed a live URL inside the app's browser preview panel so the user can see it. Accepts any absolute http:// or https:// URL, including localhost and LAN dev servers. The user gets an Open card after the turn and can open the page in a real browser tab.",
  schema,
  async execute(args) {
    const raw = args.url.trim();
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return fail(`Invalid URL: ${raw}. Provide an absolute http:// or https:// URL.`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return fail(`Unsupported protocol “${url.protocol}”. Only http:// and https:// URLs can be embedded.`);
    }
    if (!url.hostname) return fail(`Invalid URL: ${raw}. The URL needs a host name.`);

    const href = url.toString();
    const local = isLocalHost(url.hostname);
    return ok(
      [
        `url=${href}`,
        `Embedded ${href} in the browser panel for the user.`,
        local
          ? "This is a local address: the user's browser must be able to reach it, and an https app may block insecure http content."
          : "The site may refuse to be framed; the panel offers an Open in browser fallback.",
        "The user sees an Open card after this turn and can open the URL in a real browser tab from there.",
      ].join("\n"),
    );
  },
});
