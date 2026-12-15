import { Router, type Response as ExpressResponse } from "express";
import { createLogger } from "../../util/logger.ts";

const log = createLogger("browser");

export const browserRouter = Router();

const MAX_BYTES = 12 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const PASSTHROUGH = /^(image\/|text\/(?!html)|application\/(pdf|json|javascript|x-javascript|xml))/i;

/** Cloud metadata endpoints must never be reachable through the preview proxy. */
const BLOCKED_HOST = [/^169\.254\./, /^metadata\./i, /^100\.100\.100\.200$/, /^\[?fd00:ec2::254\]?$/i];

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) =>
    char === "&" ? "&amp;" : char === "<" ? "&lt;" : char === ">" ? "&gt;" : char === '"' ? "&quot;" : "&#39;",
  );
}

function errorPage(title: string, detail: string, target: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #000; color: #ededed;
    font: 13px/1.6 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; padding: 24px; }
  main { max-width: 460px; text-align: center; }
  h1 { font-size: 15px; font-weight: 500; margin: 0 0 8px; }
  p { margin: 0 0 10px; color: #a1a1a1; }
  code { display: block; margin-top: 14px; padding: 8px 10px; border: 1px solid #1f1f1f; border-radius: 8px;
    background: #0a0a0a; color: #808080; font: 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
    overflow-wrap: anywhere; }
</style></head>
<body><main>
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(detail)}</p>
  <p>Use the external-link button in the panel toolbar to open it in a real browser tab.</p>
  <code>${escapeHtml(target)}</code>
</main></body></html>`;
}

function parseTarget(raw: unknown): URL | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname) return null;
    return url;
  } catch {
    return null;
  }
}

async function readCapped(response: Response, max: number): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(await response.arrayBuffer());
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function decodeBody(bytes: Uint8Array, contentType: string): string {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/**
 * Links and forms are replayed through the proxy: navigating the frame straight to the origin would
 * hit X-Frame-Options again, and a POST cannot be re-issued as a GET.
 */
const BRIDGE_SCRIPT = `<script>(function(){
var send=function(type,url,title){try{parent.postMessage({source:"mistgram-browser",type:type,url:url,title:title},"*")}catch(e){}};
document.addEventListener("click",function(event){
  if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  var node=event.target;
  while(node&&node.nodeType!==1)node=node.parentNode;
  var anchor=node&&node.closest?node.closest("a[href]"):null;
  if(!anchor)return;
  var href=anchor.getAttribute("href")||"";
  if(!href||href.charAt(0)==="#"||/^(javascript|mailto|tel|sms|data|blob):/i.test(href))return;
  var url;try{url=new URL(href,document.baseURI)}catch(e){return}
  if(url.protocol!=="http:"&&url.protocol!=="https:")return;
  event.preventDefault();
  if(anchor.target&&anchor.target!=="_self"&&anchor.target!=="_top"){send("external",url.href);return}
  send("navigate",url.href);
},true);
document.addEventListener("submit",function(event){
  var form=event.target;
  if(!form||form.tagName!=="FORM")return;
  var method=(form.getAttribute("method")||"get").toLowerCase();
  var action=form.getAttribute("action")||document.baseURI;
  var url;try{url=new URL(action,document.baseURI)}catch(e){return}
  if(method!=="get"){event.preventDefault();send("external",url.href);return}
  var params=new URLSearchParams();
  try{new FormData(form).forEach(function(value,key){params.append(key,String(value))})}catch(e){}
  url.search=params.toString();
  event.preventDefault();
  send("navigate",url.href);
},true);
window.addEventListener("load",function(){send("title",null,document.title)});
})();</script>`;

function rewriteHtml(html: string, finalUrl: string): string {
  let out = html.replace(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/gi, "");
  const base = `<base href="${escapeHtml(finalUrl)}">`;
  if (/<base[\s>]/i.test(out)) out = out.replace(/<base[^>]*>/i, () => base);
  else if (/<head[^>]*>/i.test(out)) out = out.replace(/<head[^>]*>/i, (tag) => `${tag}${base}`);
  else out = `${base}${out}`;
  if (/<\/body>/i.test(out)) out = out.replace(/<\/body>/i, () => `${BRIDGE_SCRIPT}</body>`);
  else out = `${out}${BRIDGE_SCRIPT}`;
  return out;
}

function sendError(res: ExpressResponse, status: number, title: string, detail: string, target: string) {
  res.status(status).type("html").set("cache-control", "no-store").send(errorPage(title, detail, target));
}

browserRouter.get("/view", async (req, res) => {
  const target = parseTarget(req.query.url);
  if (!target) {
    return sendError(res, 400, "Invalid address", "The preview needs an absolute http:// or https:// URL.", String(req.query.url ?? ""));
  }
  if (BLOCKED_HOST.some((pattern) => pattern.test(target.hostname))) {
    return sendError(res, 403, "Address blocked", "Cloud metadata addresses are not reachable from the preview.", target.href);
  }

  try {
    const upstream = await fetch(target, {
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "user-agent": USER_AGENT,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "accept-language": req.headers["accept-language"] ?? "en-US,en;q=0.9",
      },
    });

    const contentType = upstream.headers.get("content-type") ?? "";
    const finalUrl = upstream.url || target.href;
    const body = await readCapped(upstream, MAX_BYTES);
    if (!body) {
      return sendError(res, 502, "Page too large", "This page is larger than the preview limit of 12 MB.", finalUrl);
    }

    if (/text\/html|application\/xhtml\+xml/i.test(contentType) || (!contentType && body.byteLength > 0)) {
      const html = rewriteHtml(decodeBody(body, contentType), finalUrl);
      res.status(upstream.ok ? 200 : upstream.status);
      res.set({
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
      });
      return res.send(html);
    }

    if (PASSTHROUGH.test(contentType)) {
      res.status(upstream.status);
      res.set({
        "content-type": contentType,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
      });
      return res.send(Buffer.from(body));
    }

    return sendError(
      res,
      415,
      "Not a web page",
      `The server returned ${contentType || "an unknown content type"}, which cannot be previewed.`,
      finalUrl,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.warn(`preview failed for ${target.href}: ${message}`);
    const timedOut = /abort|timeout/i.test(message);
    return sendError(
      res,
      502,
      timedOut ? "The site took too long" : "Could not load this page",
      timedOut
        ? "The page did not respond within 20 seconds. Check that the address is reachable."
        : `The request failed: ${message}`,
      target.href,
    );
  }
});
