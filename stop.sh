#!/usr/bin/env bash
# Stop Mistgram — frees the backend (1000) and web UI (2000) ports and any recorded PIDs.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
RUN_DIR="$ROOT/.run"

BACKEND_PORT="${BACKEND_PORT:-1000}"
WEB_PORT="${WEB_PORT:-2000}"

log() { printf '\033[2m[mistgram]\033[0m %s\n' "$*"; }

kill_tree() {
  local pid="$1"
  [ -z "$pid" ] && return 0
  kill -0 "$pid" 2>/dev/null || return 0
  kill -TERM "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null
  local i
  for i in $(seq 1 25); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.2
  done
  kill -KILL "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null
}

stop_pidfile() {
  local file="$1" label="$2" pid
  [ -f "$file" ] || return 0
  pid="$(cat "$file" 2>/dev/null)"
  rm -f "$file"
  if [ -n "$pid" ]; then
    log "stopping $label (pid $pid)"
    kill_tree "$pid"
  fi
}

port_pids() {
  local port="$1" inode fd pid
  if command -v lsof >/dev/null 2>&1; then
    lsof -ti "tcp:$port" 2>/dev/null
    return
  fi
  if command -v ss >/dev/null 2>&1; then
    ss -ltnp 2>/dev/null | awk -v p=":$port$" '$4 ~ p' | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u
    return
  fi
  if command -v netstat >/dev/null 2>&1; then
    netstat -ltnp 2>/dev/null | awk -v p=":$port$" '$4 ~ p {print $7}' | cut -d/ -f1 | grep -E '^[0-9]+$' | sort -u
    return
  fi
  if [ -r /proc/net/tcp ]; then
    inode="$(awk -v p="$(printf '%04X' "$port")" '$2 ~ ":"p"$" && $4 == "0A" {print $10; exit}' /proc/net/tcp)"
    [ -z "$inode" ] && return
    for fd in /proc/[0-9]*/fd/*; do
      if [ "$(readlink "$fd" 2>/dev/null)" = "socket:[$inode]" ]; then
        pid="${fd#/proc/}"
        echo "${pid%%/*}"
      fi
    done | sort -u
  fi
}

free_port() {
  local port="$1" pid
  for pid in $(port_pids "$port"); do
    log "freeing port $port (pid $pid)"
    if command -v taskkill >/dev/null 2>&1; then
      taskkill //PID "$pid" //F >/dev/null 2>&1
    else
      kill_tree "$pid"
    fi
  done
}

stop_pidfile "$RUN_DIR/backend.pid" "backend"
stop_pidfile "$RUN_DIR/webui.pid" "web UI"

free_port "$BACKEND_PORT"
free_port "$WEB_PORT"

# Path-scoped fallback for processes started outside start.sh (never a global pattern).
if command -v pkill >/dev/null 2>&1; then
  pkill -f "$ROOT/webui/node_modules/vite/bin/vite.js" 2>/dev/null
  pkill -f "tsx src/server/index.ts" 2>/dev/null
fi

log "stopped"
