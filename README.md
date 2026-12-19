# Mistgram

An autonomous, general-purpose AI agent that runs on your own computer. Mistgram writes files, reads
files, edits code, greps trees, applies patches, runs shell commands, reads images, scans QR codes,
extracts text from images — through **native model tool calling**, with a
real-time streaming web UI that survives browser refreshes.

It is not a chatbot wrapper: sessions are background tasks owned by the backend, they keep running
when the tab closes, and the UI attaches to a live event stream with gap-free replay.

---

## Highlights

- **Native tool calling only.** Every tool is declared as a real function definition (`tools: [...]`)
  and executed from the model's `tool_calls`. No XML/Markdown/JSON-in-text protocol, ever.
- **Zod schemas** for every tool, converted to JSON Schema function definitions at request time.
- **Skills.** Save reusable procedures under `.mistgram/skills`, manage them from the Skills page, and let the
  agent discover them with `list_skills` and read each `SKILL.md`.
- **Memory that persists.** `MEMORY.md`, `USER.md`, `SOUL.md` and `TEMP-MEMORY.md` live in
  `.mistgram/memory`. The agent reads them on the first message of every chat, rewrites them as it learns,
  and searches them with `memory_search`. Manage or extend them on the Memory page.
- **Knowledge base.** Group notes, docs pages, `curl` output or whole folders into named entries with a
  "use when" hint; the agent finds them with `knowledge_search`. Manage them on the Knowledge page.
- **OpenAI-compatible providers.** 37 built-in providers, custom providers, and local Ollama /
  LM Studio. Models are discovered from `/v1/models` and cached with context window, pricing and
  vision metadata; anything missing can be entered manually (`128k`, `1m`, `200000`).
- **Live streaming.** Provider deltas go straight to the browser over SSE (`requestAnimationFrame`
  batching), plus a WebSocket for sidebar/session state. Reasoning, text, tool calls, tool output and
  status all stream.
- **Refresh-proof.** Every event has a per-session monotonic `seq`. A refresh loads a snapshot and
  resumes at `lastSeq`; nothing is lost, nothing is duplicated.
- **Multi-session.** Any number of sessions run concurrently. Abort stops only that session.
- **Drive other ACP agents.** Connect Claude Code, Codex, Gemini CLI, OpenCode and more from
  Settings → ACP agents (15-agent catalogue with logos, plus any custom command) and let the main agent
  delegate to them with native tools. Each run streams into the chat and the side panel live.
- **Multi-agent teams.** Build unlimited teams of a leader plus any number of members, each with its own
  name, description and system prompt. The leader delegates with native tool calls, members work in
  parallel and report back, and every agent keeps its own context and transcript in one chat.
- **Automations.** Schedule a prompt — once, every N minutes, daily, weekly, monthly or with a cron
  expression, in any IANA timezone — or expose a webhook endpoint an external service can call. Every
  run becomes a normal chat in the sidebar, and each automation keeps its own run history.
- **CEO agents.** Put a CEO on top of several teams. It hands each part of a request to the right team
  leader, the leaders split the work among their members, and the CEO combines every report into one
  answer for you.
- **SQLite ingest.** `node:sqlite` (no native build, never `better-sqlite3`), WAL, a worker-thread
  writer, coalesced delta chunks and a 2-second flush from a RAM buffer.
- **ReAct loop, no iteration limit.** Thought → Action → Observation → repeat, until the task is done
  or the agent genuinely needs you.
- **Local execution.** No sandbox: file and shell tools operate on your machine with absolute paths.
- **Integrated terminal.** A real PTY terminal in the chat side panel (xterm.js) with ANSI/truecolor,
  full-screen programs, a persistent shell per chat, resize, copy/paste and restart. Commands run
  directly on your computer.
- **Generative UI.** The agent can answer with a working interface instead of only prose: charts, tables,
  forms, sliders, maps, checklists and steppers, rendered live inside the message as it writes and fully
  interactive once it finishes. Everything outside the page stays ordinary Markdown.
- **Web research.** Web search, image search, GitHub repository search and page scraping/crawling
  with DuckDuckGo, Tavily, Exa, SerpAPI and Firecrawl. Works with no key: DuckDuckGo answers first and
  Bing takes over automatically when DuckDuckGo blocks automated traffic. Pick a provider and store its
  key in Settings → Search.
- **Spoken answers.** A local [Piper](https://github.com/OHF-Voice/piper1-gpl) engine reads each reply
  aloud and shows a player at the end of the turn, and the agent can speak on demand with
  `generate_speech`. Nothing leaves the machine, and it can be switched off in Settings → Voice.

---

## Requirements

- **Node.js ≥ 22.5** (uses the built-in `node:sqlite`). Node 24+ recommended.
- macOS, Linux or Windows (Git Bash/WSL for the `.sh` scripts; `npm` scripts work natively).
- An OpenAI-compatible endpoint, or a local runtime such as Ollama or LM Studio.
- *Optional:* Python 3.9+ for spoken answers. Settings → Voice installs `piper-tts` into its own
  environment inside `.mistgram/voice` — nothing is installed system-wide.

---

## Quick start

```bash
./start.sh          # installs deps if needed, starts backend :1000 and web UI :2000
./stop.sh           # stops both (by pidfile and by port)
```

Open <http://localhost:2000>, click **Settings → Models**, add your provider API key, pick a model,
and send a prompt.

Manual start:

```bash
npm install
(cd webui && npm install)

npm run dev                     # backend on :1000 (tsx watch)
cd webui && npm run dev         # web UI on :2000 (Vite, proxies /api → :1000)
```

Production-style run (backend serves the built UI too):

```bash
npm run build                   # typecheck + vite build
npm start                       # http://localhost:1000
```

Ports can be overridden with `BACKEND_PORT` / `WEB_PORT` (and `PORT` for the backend).

---

## Run as a daemon (always on)

`start.sh` is for development: close the terminal, log out or reboot, and it is gone. The daemon is
the production path. It is a **supervisor process** that owns the server, watches it and brings it
back, plus a **boot service** so the OS starts the supervisor again after a reboot.

```bash
npm run daemon:start          # supervisor + server, detached from this terminal
npm run daemon:status         # state, pids, health, restarts, boot service
npm run daemon:install        # register the boot service (systemd / launchd / Task Scheduler)
npm run daemon:logs           # server log (--supervisor, --lines 200, --follow)
npm run daemon:stop           # stop supervisor and server
```

Anything after `--` is passed through, for example `npm run daemon -- start --port 8080`.

### What it survives

| Failure | What happens | Mechanism |
| --- | --- | --- |
| Terminal closed, SSH session dropped | keeps running | detached process group, `SIGHUP` ignored |
| Server crash, uncaught exception, `SIGKILL`, OOM kill | restarted in ~1s, then exponential backoff (1s → 30s cap) | supervisor watches the child's `exit` |
| Server hangs (event loop blocked, deadlock) | killed and restarted after 3 failed health checks (15s) | `/api/health` watchdog with a timeout |
| Crash loop (bad config, missing model) | keeps retrying forever, marked `degraded`, backoff capped at 30s | breaker slows restarts, never stops them |
| Machine reboot or power cut | back up at boot with no login required | systemd user unit + linger, launchd agent, Windows logon task |
| User logs out | keeps running | `loginctl enable-linger` (Linux), launchd agent (macOS) |
| Port still held by an orphaned server | reclaimed before starting the new one | `lsof` → `ss` → `netstat` → `fuser` → `/proc` lookup |
| Stale pid/lock file from a crash | ignored and replaced | lock records owner + pid, checked for liveness |
| Two starts at once | the second refuses to run | atomic single-instance lock |
| Log file grows forever | rotated at 5 MB, 4 files kept | size-capped writer |
| Supervisor itself dies | restarted by the OS | `Restart=always` / `KeepAlive` / wrapper loop |
| Machine sleeps | resumes and re-checks health immediately | clock-jump detection; optional sleep inhibition |
| Code updated | `npm run daemon:restart` picks it up | stop, start, new supervisor |

A process cannot keep running through a power cut — nothing can. What the daemon guarantees is that
the app is **back within seconds of boot** without anyone logging in, and that every other failure
ends in a restart instead of silence.

### Boot integration

`npm run daemon:install` detects the platform and writes the native definition:

| Platform | What is installed | Where |
| --- | --- | --- |
| Linux | systemd **user** unit, `Restart=always`, `StartLimitIntervalSec=0`, plus `enable-linger` | `~/.config/systemd/user/mistgram.service` |
| macOS | launchd agent, `RunAtLoad` + `KeepAlive` | `~/Library/LaunchAgents/dev.mistgram.daemon.plist` |
| Windows | scheduled task at logon running a wrapper that restarts the supervisor forever | Task Scheduler (`Mistgram Daemon`) |

`StartLimitIntervalSec=0` matters: with the systemd default a crash loop would leave the unit
`failed` and stopped. The supervisor is the component that should decide how often to retry.

`daemon:install` prints the exact unit it wrote, and it can be previewed without touching the system:

```bash
npm run daemon -- install --print
```

On a machine without a service manager (containers, WSL without systemd) the install refuses with an
explanation instead of half-installing; `daemon:start` still survives a closed terminal there.

### Sleep and power

- `daemon:install` enables sleep inhibition by default, so a server does not nap mid-run. Linux uses
  `systemd-inhibit`, macOS uses `caffeinate`. Disable it with
  `npm run daemon -- install --no-inhibit-sleep`.
- `daemon:start` does **not** inhibit sleep unless you ask: `npm run daemon -- start --inhibit-sleep`.
- Windows has no per-process CLI equivalent, so the daemon reports it as unsupported rather than
  changing system power settings behind your back. A sleeping Windows machine resumes and the
  supervisor re-checks health immediately.
- Closing a laptop lid still sleeps the machine unless the OS is told otherwise. That is a system
  setting, not something a user-space process can override.

### State and logs

Everything lives under `.mistgram/daemon/` (next to the database, so a `.mistgram` backup keeps it):

```
.mistgram/daemon/
├── status.json          # state, pids, restarts, last exit, health, logs
├── heartbeat            # rewritten every second (watch it from an external monitor)
├── supervisor.lock      # single-instance lock (pid + owner)
└── logs/
    ├── server.log       # the app's own output
    ├── supervisor.log   # restarts, health failures, clock jumps
    └── boot.log         # output of the detached start
```

`daemon status --json` returns the same record for scripts and monitors. A missing heartbeat for more
than a few seconds means the supervisor is gone; the boot service will restart it.

### Tuning

The defaults suit a desktop or a small server. When embedding the supervisor they can be changed:
`healthIntervalMs` (5s), `healthTimeoutMs` (4s), `maxHealthFailures` (3), `restartBaseMs` (1s),
`restartMaxMs` (30s), `maxRestartsPerWindow` (10), `stopGraceMs` (10s), `resumeThresholdMs` (30s) —
see `src/daemon/types.ts`.

---

## Using it

### Providers and models

Settings → Models is the single panel:

1. Expand a provider, paste an API key, press **Save**, then **Fetch models**.
2. Click a model to make it the active default.
3. Missing context window / vision? Click the arrow on a model row and enter it by hand — `k` for
   thousands, `m` for millions.
4. **Add provider** registers any OpenAI-compatible endpoint: name, base URL, optional key. Models are
   fetched automatically from `/models` right after creation.
5. Local runtimes: the built-in **Local Models (Ollama / LM Studio)** entry points at
   `http://localhost:11434/v1`; LM Studio usually runs on `http://localhost:1234/v1` — add it as a
   custom provider with no key.
6. **Reasoning effort**: `default` (selected by default), `low`, `medium`, `high`, `max`, or a custom
   value. It is sent as `reasoning_effort` only when the model supports it.

Search in the settings header filters providers *and* models at once.

### Workspaces

The prompt box shows the agent workspace (absolute path). Click it to browse folders, create a folder,
or set the default workspace. The default is the directory you launched Mistgram from. All tool calls
use absolute paths inside that workspace.

### Attachments

Paperclip = files, folder icon = a whole directory. Uploads land in `.mistgram/uploads/<session>/` and
are announced to the model as an explicit list of absolute paths to read first.

### Terminal

Open the right side panel and choose **Terminal**, or click the terminal icon on the right rail. It is
a real PTY-backed shell in the chat's workspace with ANSI/256/truecolor, full-screen programs,
copy/paste (`Ctrl/Cmd+Shift+C/V`), clear, restart and reconnect. The shell survives closing the panel
or switching tabs, and its output is replayed when you return. Idle sessions are reaped after 30
minutes.

### MCP servers

Model Context Protocol servers add their tools to the agent. Open **MCP** in the left rail (or
Settings → MCP) to add a server:

- **Remote**: a URL such as `https://mcp.linear.app/mcp`, with OAuth (dynamic client registration,
  PKCE and the authorization-code flow, opened in your browser) or no authentication. Streamable HTTP
  and the older HTTP+SSE transport are both supported.
- **Local**: a command such as `npx -y @modelcontextprotocol/server-filesystem /path`. Paste the JSON
  from any `mcpServers` entry — `command`, `args`, `env`, `cwd` — and Mistgram spawns it over stdio.

Discovered tools are exposed to the agent as `<server>__<tool>`, can be enabled per server, and are
shared with sub-agents only when both the global switch (Settings → MCP) and the server's own
**Allow sub-agents** toggle are on. The agent can also connect servers itself with
`list_available_mcp_servers`, `connect_local_mcp_server` and `connect_remote_mcp`; a pending OAuth
sign-in shows an **Authorize** card in the chat instead of hiding inside the tool timeline.

### Web search and scraping

`web_search`, `image_search`, `github_repository_search` and `fatch_web_urls` are available to the
agent and to sub-agents.

| Provider | Used for | Key |
| --- | --- | --- |
| DuckDuckGo | `web_search`, `image_search` | none |
| Bing | automatic fallback when DuckDuckGo serves a captcha | none |
| Tavily | `web_search`, `image_search` | `TAVILY_API_KEY` |
| Exa | `web_search` (images fall back to the keyless engines) | `EXA_API_KEY` |
| SerpAPI | `web_search`, `image_search` | `SERPAPI_API_KEY` |
| Firecrawl | `fatch_web_urls` scraping and crawling | `FIRECRAWL_API_KEY` |
| GitHub | `github_repository_search` (raises the rate limit) | `GITHUB_TOKEN` |

Settings → **Search** selects the search provider, the scraper (built-in or Firecrawl) and stores the
keys. Keys are saved locally in SQLite, masked in the UI, and never sent anywhere except the provider
they belong to. Environment variables are used as a fallback, so headless runs need no configuration.

The built-in scraper fetches pages directly from your machine, converts HTML to Markdown or text and
extracts links and images; `crawl: true` follows same-site links up to `maxPages` and `maxDepth`.

### Memory and knowledge

Two stores keep the agent oriented across sessions. Both live in `.mistgram`, so they never clutter
your project.

**Memory** (`.mistgram/memory`) is written by the agent with its normal file tools:

| File | Holds |
| --- | --- |
| `MEMORY.md` | Durable project facts, decisions, environment notes, lessons, open loops |
| `USER.md` | Stable user profile, preferences, communication style, working agreements |
| `SOUL.md` | Agent identity and operating principles |
| `TEMP-MEMORY.md` | Work-in-progress notes the agent prunes |

Files marked **Send with first request** are appended once, to the first message of every chat, so the
agent starts with context instead of asking again. Add your own `.md` files on the Memory page and toggle
each one. Settings → **Memory** has the master switch (off means nothing is injected and `memory_search`
disappears) and the switch that shares memory with sub-agents.

**Knowledge** (`.mistgram/knowledge`) holds entries you curate. Each entry has a name, a "use when" hint
and one or more files, added by uploading a file or folder, fetching a docs URL as Markdown, running a
`curl` command, or writing text directly. The agent searches every entry with `knowledge_search` and
reads the file it needs. Edit, rename or delete entries on the Knowledge page.

### Generative UI

Some answers are better used than read. When a page helps, the agent answers with a short OpenUI Lang
program in a ` ```openui-lang ` fence; the chat renders it as a live interface instead of showing the code:

```openui-lang
root = Col([Title("Plans"), Chart("bar", plans, "name", ["seats"], null, false, 220)])
plans = [{name: "Free", seats: 1}, {name: "Team", seats: 10}]
```

- Components come from the OpenUI Intelligent UI library: layout, text, inputs (sliders, selects, forms,
  radios), charts, tables, carousels, tabs, code, markdown, media, drawing, and a keyless OpenStreetMap map.
- Pages are **stateful and reactive**: moving a slider, ticking a checkbox or switching a tab recalculates
  everything on the page without another model call.
- A form button can send its result back to the agent (`@ToAssistant`), which continues the conversation
  with your choice.
- The program is stored as normal assistant text, so replay, search, export, fork and retry all work.
- Settings → **Preferences → Generative UI** turns it off, which also removes the component reference from
  the agent's instructions (~9.5k tokens per request).

The prompt that teaches the model the syntax is generated from the renderer's own library, so the two can
never drift: `npm run gen:ui-prompt` rewrites `src/agents/prompt/generative-ui.md`.

### Voice (Piper TTS)

Mistgram can read its answers aloud with [Piper](https://github.com/OHF-Voice/piper1-gpl), a small neural
text-to-speech engine that runs on your machine. No cloud service, no API key, no audio leaving the box.

- **Install once.** Settings → **Voice** → *Install Piper*. It detects `python3` (or `MISTGRAM_PYTHON`),
  creates a virtual environment in `.mistgram/voice/env`, installs `piper-tts` from PyPI and starts a
  small local HTTP server. Debian images without `ensurepip` fall back to a `pip --target` folder. If
  Python is missing you get the exact install hint instead of a stack trace.
- **Pick a voice.** The catalogue lists every published Piper voice with language, quality, sample rate
  and size; download one (or several) and select it. Voices are stored in `.mistgram/voice/voices`, so
  they survive a reinstall. A Dutch, German, Arabic, Chinese… voice works the same way.
- **Every answer is spoken.** When a turn finishes, the reply is converted to audio and attached to the
  turn as a **Spoken answer** player: play/pause, seek, download, and the voice it used. It starts by
  itself (browsers only allow that after you have interacted with the page, which you have by typing the
  prompt). Long answers are trimmed to a configurable limit; code blocks, tables, URLs and Markdown
  noise are stripped before speaking.
- **The agent can speak on demand.** `generate_speech` takes the text to read and an absolute output
  directory, writes a `.wav` there and shows a **Generated voice** player in the chat. Answers that used
  the tool are not narrated a second time.
- **Tune it.** Settings → Voice has the master switch (*Read answers aloud*), *Play automatically*, the
  voice list, a *Test voice* button, and delivery controls: speed, volume, expression, pause between
  sentences. Server start/stop/restart, uninstall and the install log live on the same page.
- **Off is off.** With *Read answers aloud* disabled nothing is synthesized, `generate_speech` is not
  offered to the model, and the settings page says so. With only *Play automatically* disabled the audio
  is still generated, but the player waits for you.
- Generated clips are kept in `.mistgram/voice/audio` (newest 240 files, nothing older than a week) and
  served from `/api/voice/audio/<file>`. A replay after a refresh never starts playback on its own.
- ACP editor sessions and team agents do not narrate: an editor has no player, and a teammate's report is
  an internal message.

### ACP (Agent Client Protocol)

Mistgram is an ACP agent, so editors that speak the protocol — Zed, JetBrains IDEs with the ACP
plugin, and any other ACP client — can use it as their coding agent. It reuses the provider, API keys,
model and custom agents you already configured here, and its tools run on the editor's project folder.

One command, no extra configuration:

```json
{
  "agent_servers": {
    "mistgram": {
      "command": "npx",
      "args": ["--yes", "mistgram"]
    }
  }
}
```

Settings → **ACP** shows the same snippet with a copy button, plus the active model and the agent
ACP sessions use. It also writes `~/.mistgram/acp.json`, which is how the command finds this app's
database from any project folder; set `MISTGRAM_ROOT` to point it somewhere else. Editors that launch
the agent from a checkout can use `npx tsx bin/mistgram.js` instead of the published package.

Streaming text, reasoning, tool calls (with file locations and live output) and the context meter all
travel over ACP `session/update` notifications, and `session/cancel` stops the turn. Tools that only
make sense in the app's own UI — `ask_for_something`, `submit_plan`, the artifact/slide/design
presenters, and the connector and MCP connect helpers — are hidden from ACP sessions.

### Call other ACP agents

The same protocol works in the other direction: Mistgram can drive other ACP agents — Claude Code, Codex,
Gemini CLI, OpenCode, GitHub Copilot CLI, Kiro, Kimi, Augment, Junie, Mistral Vibe, Poolside, OpenHands,
Pi, Grok Build and Qoder — so the main agent can hand a job to the agent that is best at it.

Open **Settings → ACP agents**. The catalogue lists every agent with its logo, launch command and what it
needs to sign in. **Connect** saves the command and starts the process; **Add agent** takes any command,
arguments, environment variables and working directory if your agent is not in the list.

```bash
npm i -g @zed-industries/claude-code-acp   # or let the preset run it through npx
```

Each connected agent keeps its own login, model and billing — Mistgram only talks to it. The agent gets six
tools: `list_available_acp_agents`, `connect_acp_agents`, `call_connected_acp_agents`,
`start_new_acp_agent_session`, `Interrupt_acp_agent` and `delete_acp_agents`. A call runs in the chat's
workspace, keeps one conversation per chat with that agent, and can run in the background while the main
agent keeps working.

Every run shows up in the chat: the tool row and a card link to the side panel's **ACP agents** tab, which
streams the external agent's reasoning, tool calls and answer live — the same view a sub-agent gets.
Sub-agents cannot start or connect external agents; only the main agent can.

### Multi-agent teams

- Open **Multi-agent** from the left rail, choose **New team**, then describe the leader (name,
  description, system prompt) and use **Add team member** for as many teammates as you want. Every
  agent can also carry its own logo.
- **Open chat** starts a chat for that team: the leader is selected first, and the left rail lists the
  leader and members with live status. Click any of them to read that agent's own transcript.
- Ask the leader for something. It lists the team with `list_agent_team_members`, delegates with
  `delegate_task_or_send_message`, checks progress with `get_team_members_status`, and combines the
  reports into its answer. Members run in parallel; a member that finishes must report to the leader,
  and the manager nudges it once if it forgets.
- Messages between agents appear in the transcript as a **From <name>** bubble. Agents also exchange
  messages while working: a message for a busy agent is delivered after its current tool results
  instead of interrupting it.
- Every agent gets a team system prompt appended to the persona you wrote: who it is, the exact IDs of
  the agents it may message, how to delegate, how to report, and — importantly — how the team runs. It
  explains that each arrow in `user → CEO → leader → member → report → CEO → user` is a separate run, so
  **ending the turn is how an agent waits** and the report wakes it. Polling is spelled out and banned
  (`sleep 30`, `watch`, `tail -f`, `while true`, repeated status checks, "are you done?" messages), with
  a "your turn ends when…" rule for each role — so agents stop after delegating instead of burning tokens.
- You can talk to any member directly — useful for follow-ups that do not need the leader.

### CEO agents

- Open **Multi-agent**, choose **Create CEO**, then describe it (name, description, system prompt, logo)
  and tick the teams it controls. It needs at least one team.
- **Open chat** starts a CEO chat. The left rail shows the CEO and **only the team leaders**; open a
  leader to drop its members down beneath it, so a large organisation stays readable.
- Ask the CEO for something. It decides which team owns which part, delegates with
  `delegate_task_or_send_message`, and each leader splits that task among its own members. The leaders
  report to the CEO and the CEO answers you with the combined result.
- The CEO only reaches team leaders, a leader only reaches its own members plus the CEO, and a member
  only reaches its team — so work never jumps between teams by accident.
- If a leader finishes without answering the CEO, it is nudged once, exactly like a member that forgets
  to report to its leader. Deleting a CEO deletes its chats but keeps the teams.
- Team chats behave like normal chats: they appear in the sidebar, stream live, survive a refresh, and
  can be archived, renamed, exported or deleted.

### Automations

Open **Automations** in the rail to create, edit, pause, run and delete scheduled work.

- **Normal schedule.** Pick a trigger: **Once** (a date and time), **Interval** (every N minutes, hours
  or days), **Daily**, **Weekly** (any set of weekdays), **Monthly** (day of month) or **Cron** (a
  5-field expression such as `0 9 * * 1-5`, with presets for the common ones). Choose the timezone from
  any IANA zone, and optionally a start and end date. The editor previews the next five runs before you
  save, computed with the same engine the scheduler uses (DST-safe).
- **Webhook schedule.** Saving creates a private URL (`/api/automations/hooks/<id>/<secret>`). Copy it
  from the card menu and point the sending service at it. Authentication is the secret URL, an
  HMAC-SHA256 signature of the raw body, or a fixed header token. Add an optional payload filter
  (`action` equals `opened`), a cooldown, an hourly cap, an idempotency header, and use
  `{{payload}}`, `{{field:issue.title}}`, `{{header:X-Event}}`, `{{event}}`, `{{method}}` or
  `{{query:source}}` inside the prompt to shape the message. The payload is appended automatically when
  the prompt does not reference it.
- Every run starts a **new chat** with the automation's prompt, so it streams, survives a refresh and
  appears in the sidebar like any other chat (with a calendar icon). **Run now** starts one
  immediately; **History** shows each run's status, trigger, duration, error and a link to its chat.
- **Pause** stops the schedule (or the endpoint); **Duplicate** creates a paused copy; **Rotate secret**
  invalidates the old webhook URL. A run limit (minutes) aborts a runaway chat, and a failed run keeps
  its error on the card and in the history.

### Channels (Telegram, WhatsApp, WeChat, Discord, Slack, webchat)

Open **Channels** in the rail to reach the agent from a phone or another app. Each conversation gets
its own chat, and the channel only carries the final answer, generated voice and attached files.

- **Telegram** — long polling with a BotFather token. No public URL. Optional allowed-chat list.
- **Discord** — REST polling with a bot token and channel ID (enable Message Content Intent).
- **Slack** — Web API polling with a bot token and channel ID (invite the bot).
- **WhatsApp** — Cloud API webhook: phone number ID, access token, verify token and an HTTPS URL.
- **WeChat** — Official Account webhook: AppID, AppSecret, server token and a public URL.
- **Webchat** — a built-in widget page you can share or embed; no account or token.

Files sent on a channel are downloaded and attached to the chat; files the agent attaches and the
speech it generates are uploaded back. If a task is already running, the channel replies that it is
busy and queues the message; `/stop`, `/status`, `/new`, `/files`, `/rename`, `/workspace`,
`/archive` and `/help` work on every channel. Channel chats hide tools that need the Mistgram UI
(questions, plans, artifact/slide/design presenters) but keep files, shell, search, memory,
scheduling and voice.

See [docs/channels.md](docs/channels.md) for platform-by-platform setup, limits and troubleshooting.

### Sessions

- A new chat creates a 30-character session id (`[a-z0-9]`, `crypto.randomBytes`, no modulo bias) and
  navigates to `/chat/session=<id>`. That URL is shareable and restores the session directly.
- Sessions keep running when you navigate away, open another chat, or refresh the page.
- **Stop** aborts only the current session's in-flight LLM request and running tools.
- The sidebar shows live status dots, titles and relative timestamps, pushed over WebSocket.

---

## Architecture

```
bin/mistgram.js      `npx --yes mistgram`: tsx loader + ACP stdio entry
src/
  acp/               ACP agent: stdio transport, session updates, editor config
  agents/            ReAct loop (agent.ts) + prompt/system-prompt.md
  db/                node:sqlite connection, schema, typed statements (repo.ts)
  datadir/           .mistgram creation, uploads, path helpers
  voice/             Piper TTS: installer, managed server, voice catalogue, speech synthesis
  providers/         one file per built-in provider + registry, service, streaming client, metadata
  server/            Express app, SSE, static hosting, routes/{sessions,providers,settings,fs,uploads,models}
  session/           event log, in-process bus, session runtime, manager
  skills/            skill store: skills.json registry, create/update/delete/import, repair
  tools/             one folder per tool: tool.ts + tool.test.ts, index.ts
  worker/            worker_threads SQLite writer
webui/               React 19 + Vite frontend (pages/, components/, lib/)
```

### Streaming pipeline

```
provider SSE ──► provider client ──► session event bus ──► SSE subscribers (16–50 ms batches) ──► browser
                                            │
                                            └──► RAM buffer ──(every 2 s, single txn)──► SQLite
```

- Deltas are held in RAM (a browser refresh cannot touch them) and flushed every 2 s, on
  finish/abort/error, and on graceful shutdown.
- Consecutive text/reasoning deltas are coalesced into one row per stream per flush, so row count
  tracks chunks, not tokens. The writer runs in a `worker_threads` worker with prepared statements,
  WAL, `synchronous=NORMAL`, `temp_store=MEMORY`, large `cache_size`/`mmap_size` and `busy_timeout`.
- The `events` table is `WITHOUT ROWID` and keyed `(session_id, seq)`.
- On boot, sessions left `running` by a crash are marked `interrupted`.

### Replay

`GET /api/sessions/:id` returns the materialized messages plus `lastSeq` (persisted rows + RAM tail).
`GET /api/sessions/:id/events?after=<seq>` (SSE, also honours `Last-Event-ID`) continues from there.
Clients dedupe by `seq`; if an exact tail cannot be reconstructed the server sends `event: reset` and
the client re-reads the snapshot. Result: refresh → instant history → live continuation, no gaps.

---

## HTTP API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | version, sqlite version, datadir |
| GET | `/api/sessions` | list sessions |
| POST | `/api/sessions` | create `{ workspace?, providerId?, modelId?, title? }` |
| GET | `/api/sessions/:id` | snapshot: `{ session, messages, lastSeq, persistedSeq }` |
| GET | `/api/sessions/:id/events?after=` | SSE event stream (`Last-Event-ID` supported) |
| POST | `/api/sessions/:id/messages` | `{ text, attachments? }` — queue a user turn |
| POST | `/api/sessions/:id/abort` | abort this session only |
| PATCH | `/api/sessions/:id` | rename / change workspace |
| DELETE | `/api/sessions/:id` | delete session and its events |
| GET | `/api/skills` | list skills + storage status |
| POST | `/api/skills` | create a skill from text or an absolute source directory |
| PATCH/DELETE | `/api/skills/:name` | edit/rename or delete a skill |
| GET | `/api/skills/:name` | skill metadata + SKILL.md content |
| POST | `/api/skills/import` | import a skills.json registry |
| POST | `/api/skills/repair` | recreate missing folder/registry and rescan |
| GET/POST | `/api/providers` | list / create providers |
| PATCH/DELETE | `/api/providers/:id` | update key or base URL / delete |
| GET | `/api/providers/:id/models` | cached models |
| POST | `/api/providers/:id/models/refresh` | fetch from the provider |
| POST | `/api/providers/:id/models/override` | manual context window / vision |
| GET/PUT | `/api/settings` | defaults: provider, model, workspace, reasoning effort, search/scrape providers and keys (masked) |
| GET | `/api/fs/list?path=` | directory listing (folders only) |
| POST | `/api/fs/mkdir` | create folder |
| POST | `/api/fs/default` | set default workspace |
| POST | `/api/uploads?session=` | multipart upload |
| GET | `/api/models/search?q=` | search the model catalog |
| GET | `/api/voice` | voice status, settings, downloaded voices, catalogue (`?catalog=refresh` refetches) |
| PUT | `/api/voice/settings` | enable, auto-play, voice, speed/volume/expression/pause |
| POST | `/api/voice/install` · `/uninstall` | install `piper-tts` into the managed environment / remove it |
| POST | `/api/voice/start` · `/stop` · `/restart` | control the local Piper server |
| POST | `/api/voice/voices/download` | download a voice from the catalogue |
| DELETE | `/api/voice/voices/:id` | delete a downloaded voice |
| POST | `/api/voice/preview` | synthesize a short sample (Settings → Test voice) |
| GET | `/api/voice/audio/:file` | generated WAV (supports Range requests for seeking) |
| WS | `/api/ws` | global session status/title stream |
| WS | `/api/terminal?id=&cwd=&cols=&rows=` | persistent PTY shell (input, resize, restart, output replay) |

---

## Teams API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` · `POST` | `/api/teams` | list / create a team |
| `GET` · `PUT` · `DELETE` | `/api/teams/:id` | read / update / delete a team |
| `GET` · `POST` | `/api/teams/:id/chats` | chats of a team / start a chat |
| `GET` · `PATCH` | `/api/teams/chats/:chatId` | live roster + session / model and workspace |
| `GET` | `/api/teams/chats/:chatId/agents/:agentId` | snapshot for one agent |
| `GET` | `/api/teams/chats/:chatId/agents/:agentId/events` | SSE replay + live for one agent |
| `POST` | `/api/teams/chats/:chatId/agents/:agentId/messages` | send a message to one agent |
| `POST` | `/api/teams/chats/:chatId/agents/:agentId/abort` · `/clear` | abort / reset one agent |
| `GET` · `POST` | `/api/ceos` | list / create a CEO agent |
| `GET` · `PATCH` · `DELETE` | `/api/ceos/:id` | read / update / delete a CEO agent |
| `POST` | `/api/ceos/:id/chats` | start a CEO chat over its teams |

## Automations API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/automations` | schedules, counts, next run, server timezone and zone list |
| `POST` | `/api/automations` | create a schedule (`method: "normal" \| "webhook"`) |
| `GET` · `PATCH` · `DELETE` | `/api/automations/:id` | read (+ recent runs) / update / delete |
| `POST` | `/api/automations/:id/run` | run now (creates a chat) |
| `POST` | `/api/automations/:id/stop` | abort the active run |
| `POST` | `/api/automations/:id/enable` · `/disable` | activate / pause |
| `POST` | `/api/automations/:id/duplicate` | copy as a paused automation |
| `POST` | `/api/automations/:id/rotate-secret` | new webhook URL |
| `POST` | `/api/automations/:id/test` | send a synthetic event through the real path |
| `GET` | `/api/automations/:id/runs?limit=` | run history |
| `POST` | `/api/automations/preview` | next N occurrences for a trigger (editor preview) |
| `POST` · `GET` | `/api/automations/hooks/:id/:secret` | public webhook trigger (secret URL, HMAC or header token) |

## Tools

All tools require absolute paths and run locally on your machine.

| Tool | What it does |
| --- | --- |
| `file_write` | Create or overwrite a file (creates parent dirs) |
| `file_read` | Read a text file with line ranges |
| `file_list` | List a directory |
| `read_directory` | Recursive tree view with depth/size limits |
| `grep` | Regex search across files (ripgrep-like options) |
| `astgrep` | Structural code search via `@ast-grep/napi` |
| `lsp` | Code intelligence from a real language server: definitions, references, hover, document/workspace symbols, implementations, call hierarchy |
| `glob` | Pattern-based file discovery |
| `str_replace` | Exact string replacement with occurrence control |
| `apply_patch` | Apply a multi-file patch atomically |
| `read_image` | Load an image for the model (vision) |
| `scan_qr_code` | Decode QR codes from an image |
| `fetch_text_from_image` | OCR an image with `tesseract.js` |
| `generate_speech` | Read text aloud with the local Piper voice, save the WAV to an absolute directory and show a player |
| `web_search` | Search the web through DuckDuckGo (Bing fallback), Tavily, Exa or SerpAPI |
| `image_search` | Find images and return their URLs (Tavily, SerpAPI, DuckDuckGo with Bing fallback) |
| `github_repository_search` | Search GitHub repositories with the full search syntax |
| `fatch_web_urls` | Fetch a page or crawl a small site as Markdown, text, JSON, links and images |
| `create_skill` | Save a completed skill directory into `.mistgram/skills` and register it |
| `list_skills` | List saved skills with descriptions and absolute SKILL.md paths |
| `memory_search` | Search every persistent memory file and return matching lines |
| `knowledge_search` | Search every knowledge entry and return matching lines |
| `shall_tool` | Run a shell command with live stdout/stderr streaming |
| `list_available_mcp_servers` | List connected MCP servers, their status and enabled tools |
| `connect_local_mcp_server` | Register a stdio MCP server from a pasted `mcpServers` JSON entry |
| `connect_remote_mcp` | Register a remote MCP server over HTTP/SSE, running the OAuth flow when needed |
| `list_available_acp_agents` | List connected external ACP agents with their ids, status and version |
| `connect_acp_agents` | Save an ACP agent launch command (command, args, env, cwd) and connect it |
| `call_connected_acp_agents` | Run one or many ACP agents, in the foreground or in the background |
| `start_new_acp_agent_session` | Drop the stored ACP session so the next call starts a fresh conversation |
| `Interrupt_acp_agent` | Cancel the agent's running turn and send a new instruction |
| `delete_acp_agents` | Stop an ACP agent process and delete its sessions and runs |

### Language servers

`lsp` talks to an installed language server over stdio. It picks one from the file extension
(TypeScript, Python, Go, Rust, C/C++, Java, C#, Ruby, PHP, Kotlin, Swift, Lua, Zig, Bash, JSON, YAML
are built in) and prints `path:line:character` with the source line, so the answer is readable without
another tool call. Line and character are 1-based.

```json
{ "operation": "findReferences", "filePath": "/abs/project/src/math.ts", "line": 6, "character": 17 }
```

Servers are spawned once per project root, reused, and reaped after 10 idle minutes. When the binary is
missing the tool says so and prints the install command (`npm install -g typescript-language-server
typescript`, `go install golang.org/x/tools/gopls@latest`, …). Override or add servers in
`.mistgram/lsp/lsp.json` — an entry with a known `id` replaces that built-in, a new `id` is tried first:

```json
{
  "servers": [
    { "id": "typescript", "command": "/opt/ts/bin/typescript-language-server", "args": ["--stdio"] },
    { "id": "vue", "command": "vue-language-server", "args": ["--stdio"], "extensions": [".vue"], "languageId": "vue", "rootMarkers": ["package.json"] }
  ]
}
```

Connected MCP servers add one tool per discovered capability (`<server>__<tool>`); connector apps
managed by Composio add theirs the same way.

Every tool has a test file that exercises the real filesystem — no mocks:

```bash
npm test        # node:test via tsx
```

---

## Skills

Skills are reusable procedures stored under `.mistgram/skills/<name>/`. Each skill has a `SKILL.md`
plus any reference files it needs. The name and description live only in the registry at
`.mistgram/skills/skills.json`; they are not injected into `SKILL.md`. The registry records each skill's
name, description and absolute `SKILL.md` path.

- Open **Skills** in the sidebar to create, edit, rename, delete, import or repair skills.
- Import an existing `skills.json` file (or paste its JSON) to bring skills in from another machine.
- If the folder or registry is deleted, Mistgram recreates it automatically; **Repair / rescan** also
  reconciles manually added skill folders with the registry.
- The agent discovers skills with `list_skills`, reads the returned `SKILL.md` with `file_read`, and saves
  new reusable skills with `create_skill`.

---

## Data directory

Created automatically next to where you launch the app:

```
.mistgram/
  db/mistgram.sqlite      sessions, events, providers, models, settings (WAL)
  uploads/<session>/      files and folders attached in the UI
  skills/skills.json      skill registry (name, description, absolute SKILL.md path)
  skills/<name>/          saved skill files, including SKILL.md
  memory/memory.json      memory registry; MEMORY.md, USER.md, SOUL.md, TEMP-MEMORY.md + custom files
  knowledge/knowledge.json  knowledge registry; one folder per entry with KNOWLEDGE.md and files/
  voice/env/              managed Python environment with piper-tts (optional feature)
  voice/voices/           downloaded Piper voices (<id>.onnx + .onnx.json)
  voice/audio/            generated speech clips served to the chat player
```

Existing installs are migrated automatically on first start: `.mythgram/` is renamed to `.mistgram/`
and `mythgram.sqlite` becomes `mistgram.sqlite`. Legacy `MYTHGRAM_ROOT` and `MYTHGRAM_LOG_LEVEL`
environment variables are still accepted. Browser drafts, sidebar widths and terminal ids stored under
`mythgram.*` are moved to `mistgram.*` on first load.

---

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | backend with watch mode on :1000 |
| `npm start` | backend on :1000 |
| `npm run build` | typecheck + production build of the web UI |
| `npm run typecheck` | backend and frontend TypeScript checks |
| `npm test` | tool, terminal, context, MCP and ACP test suite |
| `npm run acp` | run the ACP agent over stdio (`npx --yes mistgram` after publishing) |
| `npm run lint` | oxlint |
| `npm run daemon` | daemon CLI: `start`, `stop`, `restart`, `status`, `logs`, `install`, `uninstall`, `doctor` |
| `npm run daemon:start` · `daemon:stop` · `daemon:status` · `daemon:logs` | shortcuts for the four commands used daily |
| `npm run daemon:install` · `daemon:uninstall` | register or remove the boot service |
| `./start.sh` / `./stop.sh` | run/stop both services (development) |

---

## Troubleshooting

- **"no key" on a provider** — save an API key first; `/models` is unauthenticated on some providers
  but chat is not.
- **Fetch models fails** — check the base URL ends with `/v1` (or the provider's documented path) and
  that the machine can reach it. Local runtimes must be running.
- **Context meter shows `—`** — the provider did not report a context window; set it manually on the
  model row.
- **ACP client cannot start the agent** — run `npx --yes mistgram --help` in a terminal; it must print
  the usage text. If it says no model is configured, pick one in Settings → Models.
- **Voice install says Python was not found** — install Python 3.9+ (`python3 --version`), or point
  `MISTGRAM_PYTHON` at an interpreter, then press *Install Piper* again.
- **No audio plays after an answer** — the browser blocks sound until you interact with the page, and
  *Play automatically* may be off. Press play on the card, or check Settings → Voice.
- **"No Piper voice is downloaded"** — install Piper, then download a voice from the catalogue; the
  first download becomes the active voice.
- **Port already in use** — `./stop.sh`, `npm run daemon:stop --force`, or run with
  `BACKEND_PORT=1001 WEB_PORT=2001 ./start.sh`.
- **The app is not running after a reboot** — `npm run daemon:status`; if the boot service is missing,
  `npm run daemon:install` (it needs systemd, launchd or Task Scheduler; containers have none).
- **The daemon keeps restarting the server** — `npm run daemon:logs -- --supervisor` shows the reason
  (usually a port conflict, a missing model or a provider key), then `npm run daemon:status`.
- **Windows** — use Git Bash or WSL for `start.sh`/`stop.sh`; `npm run dev` works in PowerShell.

---

## License

MIT
