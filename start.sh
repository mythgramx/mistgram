#!/usr/bin/env bash
# Mistgram launcher — backend on :1000, web UI on :2000 (Vite proxies /api to the backend).
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

BACKEND_PORT="${BACKEND_PORT:-1000}"
WEB_PORT="${WEB_PORT:-2000}"
RUN_DIR="$ROOT/.run"
mkdir -p "$RUN_DIR"

log() { printf '\033[2m[mistgram]\033[0m %s\n' "$*"; }

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required (>= 22.5). Install it from https://nodejs.org" >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Node.js >= 22.5 is required (found $(node -v))." >&2
  exit 1
fi

if [ ! -d "$ROOT/node_modules" ]; then
  log "installing backend dependencies…"
  npm install --no-fund --no-audit || exit 1
fi

if [ ! -d "$ROOT/webui/node_modules" ]; then
  log "installing web UI dependencies…"
  (cd "$ROOT/webui" && npm install --no-fund --no-audit) || exit 1
fi

port_busy() {
  if command -v lsof >/dev/null 2>&1; then
    lsof -ti "tcp:$1" >/dev/null 2>&1
  else
    (exec 3<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1 && exec 3>&-
  fi
}

if port_busy "$BACKEND_PORT"; then
  log "backend already listening on :$BACKEND_PORT"
else
  log "starting backend on :$BACKEND_PORT"
  if command -v setsid >/dev/null 2>&1; then
    setsid nohup env PORT="$BACKEND_PORT" npx tsx src/server/index.ts >"$RUN_DIR/backend.log" 2>&1 </dev/null &
  else
    nohup env PORT="$BACKEND_PORT" npx tsx src/server/index.ts >"$RUN_DIR/backend.log" 2>&1 </dev/null &
  fi
  echo $! >"$RUN_DIR/backend.pid"
fi

if port_busy "$WEB_PORT"; then
  log "web UI already listening on :$WEB_PORT"
else
  log "starting web UI on :$WEB_PORT"
  if command -v setsid >/dev/null 2>&1; then
    (cd "$ROOT/webui" && setsid nohup env WEB_PORT="$WEB_PORT" API_TARGET="http://127.0.0.1:$BACKEND_PORT" npm run dev >"$RUN_DIR/webui.log" 2>&1 </dev/null) &
  else
    (cd "$ROOT/webui" && nohup env WEB_PORT="$WEB_PORT" API_TARGET="http://127.0.0.1:$BACKEND_PORT" npm run dev >"$RUN_DIR/webui.log" 2>&1 </dev/null) &
  fi
  echo $! >"$RUN_DIR/webui.pid"
fi

for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$BACKEND_PORT/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

log "backend  http://localhost:$BACKEND_PORT  (logs: .run/backend.log)"
log "web UI   http://localhost:$WEB_PORT  (logs: .run/webui.log)"
log "datadir  $ROOT/.mistgram"
