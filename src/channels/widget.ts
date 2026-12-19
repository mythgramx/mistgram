import type { ChannelRecord } from "./types.ts";
import { escapeHtml } from "./util.ts";

/**
 * The standalone webchat page. It is intentionally dependency-free: one HTML document, inline CSS
 * and JS, no build step and no access to the app's own bundle. That keeps it usable from any phone
 * browser and safe to expose as a capability URL.
 */
export function webchatWidgetHtml(channel: ChannelRecord): string {
  const title = escapeHtml(channel.name || "Mistgram");
  const welcome = escapeHtml(String(channel.config.welcome ?? "Hi! Send a task and I will run it on this machine."));
  const channelId = escapeHtml(channel.id);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#000000">
<title>${title}</title>
<link rel="icon" href="data:,">
<style>
  :root { color-scheme: dark; --bg:#000; --surface:#121212; --line:#1f1f1f; --fg:#ededed; --muted:#a1a1a1; --faint:#808080; --btn:#ededed; }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { height: 100%; }
  body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    display:flex; flex-direction:column; min-height:100dvh; }
  header { position:sticky; top:0; z-index:2; display:flex; align-items:center; gap:10px; padding:14px 16px;
    padding-top:calc(14px + env(safe-area-inset-top)); background:rgba(0,0,0,.92); border-bottom:1px solid var(--line); }
  .mark { width:26px; height:26px; border-radius:50%; background:var(--fg); opacity:.92; }
  header h1 { font-size:14px; font-weight:500; margin:0; letter-spacing:-.01em; }
  header p { margin:0; font-size:11px; color:var(--faint); }
  main { flex:1; overflow-y:auto; padding:16px 14px 120px; display:flex; flex-direction:column; gap:12px; }
  .row { display:flex; }
  .row.user { justify-content:flex-end; }
  .bubble { max-width:min(680px, 86%); padding:10px 13px; border-radius:14px; white-space:pre-wrap; overflow-wrap:anywhere;
    background:var(--surface); border:1px solid var(--line); }
  .row.user .bubble { background:var(--fg); color:#0a0a0a; border-color:transparent; }
  .bubble.system { background:transparent; border:1px dashed var(--line); color:var(--muted); font-size:13px; }
  .files { display:flex; flex-direction:column; gap:6px; margin-top:8px; }
  .file { display:flex; align-items:center; gap:8px; font-size:13px; color:var(--muted); text-decoration:none;
    border:1px solid var(--line); border-radius:10px; padding:7px 10px; background:#0a0a0a; }
  .file:hover { color:var(--fg); border-color:#2a2a2a; }
  .file span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .typing { color:var(--faint); font-size:12px; padding:0 4px; }
  footer { position:fixed; inset:auto 0 0 0; background:#000; border-top:1px solid #101010; padding:10px 12px calc(12px + env(safe-area-inset-bottom)); }
  .composer { display:flex; align-items:flex-end; gap:8px; max-width:760px; margin:0 auto; background:var(--surface);
    border:1px solid var(--line); border-radius:16px; padding:8px; }
  textarea { flex:1; resize:none; border:0; outline:0; background:transparent; color:var(--fg); font:inherit;
    min-height:24px; max-height:140px; padding:6px 4px; }
  textarea::placeholder { color:var(--faint); }
  button { border:0; cursor:pointer; }
  .icon { width:38px; height:38px; display:grid; place-items:center; border-radius:12px; background:transparent; color:var(--muted); }
  .icon:active { background:#1a1a1a; }
  .send { width:38px; height:38px; border-radius:50%; background:var(--btn); color:#0a0a0a; display:grid; place-items:center; }
  .send:disabled { opacity:.4; }
  .chips { display:flex; gap:6px; flex-wrap:wrap; max-width:760px; margin:0 auto 8px; }
  .chip { background:#141414; border:1px solid var(--line); color:var(--muted); font-size:12px; border-radius:999px; padding:5px 10px; }
  .error { color:#ff9b9b; font-size:12px; max-width:760px; margin:0 auto 8px; }
  svg { width:18px; height:18px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }
</style>
</head>
<body>
<header>
  <span class="mark" aria-hidden="true"></span>
  <div><h1>${title}</h1><p>Mistgram · replies arrive when the task finishes</p></div>
</header>
<main id="log" aria-live="polite"></main>
<footer>
  <div class="chips">
    <button class="chip" data-cmd="/new">New chat</button>
    <button class="chip" data-cmd="/status">Status</button>
    <button class="chip" data-cmd="/stop">Stop</button>
    <button class="chip" data-cmd="/help">Help</button>
  </div>
  <div class="error" id="error" hidden></div>
  <form class="composer" id="composer">
    <input id="files" type="file" multiple hidden>
    <button type="button" class="icon" id="attach" title="Attach files" aria-label="Attach files">
      <svg viewBox="0 0 24 24"><path d="M21.4 11.05 12.25 20.2a5.5 5.5 0 0 1-7.78-7.78l8.49-8.48a3.5 3.5 0 0 1 4.95 4.95l-8.49 8.48a1.5 1.5 0 0 1-2.12-2.12l7.78-7.78"/></svg>
    </button>
    <textarea id="text" rows="1" placeholder="Send a task…" autocomplete="off"></textarea>
    <button class="send" id="send" type="submit" aria-label="Send">
      <svg viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7"/></svg>
    </button>
  </form>
</footer>
<script>
(function () {
  var channelId = ${JSON.stringify(channel.id)};
  var welcome = ${JSON.stringify(String(channel.config.welcome ?? ""))};
  var log = document.getElementById("log");
  var text = document.getElementById("text");
  var send = document.getElementById("send");
  var fileInput = document.getElementById("files");
  var error = document.getElementById("error");
  var key = "mistgram.webchat." + channelId;
  var conversationId = localStorage.getItem(key);
  if (!conversationId) {
    conversationId = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/-/g, "");
    localStorage.setItem(key, conversationId);
  }
  var lastSeq = 0;
  var pendingFiles = [];
  var busy = false;

  function bubble(role, value) {
    var row = document.createElement("div");
    row.className = "row " + role;
    var box = document.createElement("div");
    box.className = "bubble" + (role === "system" ? " system" : "");
    box.textContent = value;
    row.appendChild(box);
    log.appendChild(row);
    log.scrollTop = log.scrollHeight;
    return box;
  }

  function fileLinks(box, files) {
    if (!files || !files.length) return;
    var wrap = document.createElement("div");
    wrap.className = "files";
    files.forEach(function (file) {
      var link = document.createElement("a");
      link.className = "file";
      link.href = file.url;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.textContent = "↓ " + file.name;
      wrap.appendChild(link);
    });
    box.appendChild(wrap);
  }

  function showError(message) {
    error.textContent = message || "";
    error.hidden = !message;
  }

  async function poll() {
    try {
      var res = await fetch("/api/channels/webchat/" + channelId + "/messages?conversationId=" + encodeURIComponent(conversationId) + "&after=" + lastSeq, { cache: "no-store" });
      if (!res.ok) return;
      var data = await res.json();
      (data.messages || []).forEach(function (message) {
        lastSeq = Math.max(lastSeq, message.seq);
        if (!message.text && (!message.files || !message.files.length)) return;
        var box = bubble("bot", message.text || "File");
        fileLinks(box, message.files);
      });
    } catch (e) {}
  }

  async function post(form) {
    showError("");
    send.disabled = true;
    try {
      var res = await fetch("/api/channels/webchat/" + channelId + "/messages", { method: "POST", body: form });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(data.error || "Could not send the message.");
      return true;
    } catch (e) {
      showError(e.message || "Could not send the message.");
      return false;
    } finally {
      send.disabled = false;
      poll();
    }
  }

  function submit(value) {
    var body = value.trim();
    if (!body && !pendingFiles.length) return;
    var form = new FormData();
    form.append("conversationId", conversationId);
    form.append("text", body);
    pendingFiles.forEach(function (file) { form.append("files", file); });
    pendingFiles = [];
    fileInput.value = "";
    bubble("user", body || "(" + "file" + ")");
    text.value = "";
    text.style.height = "auto";
    post(form);
  }

  document.getElementById("composer").addEventListener("submit", function (event) {
    event.preventDefault();
    submit(text.value);
  });
  document.getElementById("attach").addEventListener("click", function () { fileInput.click(); });
  fileInput.addEventListener("change", function () {
    pendingFiles = Array.prototype.slice.call(fileInput.files || []);
    if (pendingFiles.length) bubble("system", pendingFiles.length + " file" + (pendingFiles.length === 1 ? "" : "s") + " ready to send");
  });
  document.querySelectorAll(".chip").forEach(function (chip) {
    chip.addEventListener("click", function () { submit(chip.dataset.cmd || ""); });
  });
  text.addEventListener("input", function () {
    text.style.height = "auto";
    text.style.height = Math.min(text.scrollHeight, 140) + "px";
  });
  text.addEventListener("keydown", function (event) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit(text.value);
    }
  });

  if (welcome) bubble("system", welcome);
  bubble("system", "Send a task, attach files, or use /new, /status, /stop and /help.");
  poll();
  setInterval(poll, 1500);
})();
</script>
</body>
</html>`;
}
