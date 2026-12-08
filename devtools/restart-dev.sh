#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT=3000
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/weiqi-bot"
LOG_FILE="$STATE_DIR/dev.log"
PID_FILE="$STATE_DIR/dev.pid"
mkdir -p "$STATE_DIR"

# Stop only the process currently listening on port 3000, and only if it
# belongs to this project's Vite dev server.
listener_pid="$(ss -ltnp "sport = :$PORT" 2>/dev/null | sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p' | head -n1 || true)"
if [[ -n "$listener_pid" ]]; then
  cmdline="$(ps -p "$listener_pid" -o args= 2>/dev/null || true)"
  if [[ "$cmdline" == *"$ROOT/node_modules/.bin/vite"* ]]; then
    echo "Stopping existing weiqi-bot dev server (PID $listener_pid)..."
    kill -TERM "$listener_pid" 2>/dev/null || true
    for _ in {1..30}; do
      kill -0 "$listener_pid" 2>/dev/null || break
      sleep 0.2
    done
  else
    echo "Port $PORT is occupied by another process; refusing to stop it."
    echo "PID: $listener_pid"
    echo "Command: $cmdline"
    exit 1
  fi
fi

if ss -ltn "sport = :$PORT" 2>/dev/null | grep -q LISTEN; then
  echo "Port $PORT is still occupied; restart cancelled."
  exit 1
fi

cd "$ROOT"
nohup npm run dev -- --host 0.0.0.0 --port "$PORT" >> "$LOG_FILE" 2>&1 < /dev/null &
new_pid=$!
echo "$new_pid" > "$PID_FILE"

for _ in {1..40}; do
  if curl -fsS "http://127.0.0.1:$PORT/" >/dev/null 2>&1; then
    echo "weiqi-bot dev server restarted successfully."
    echo "URL: http://<server-ip>:$PORT/"
    echo "PID: $new_pid (launcher; Vite child process may have a different PID)"
    echo "Log: $LOG_FILE"
    exit 0
  fi
  if ! kill -0 "$new_pid" 2>/dev/null; then
    echo "Dev server exited during startup. Recent log:"
    tail -n 40 "$LOG_FILE" || true
    exit 1
  fi
  sleep 0.25
done

echo "Dev server was launched but did not respond within 10 seconds."
echo "Log: $LOG_FILE"
tail -n 30 "$LOG_FILE" || true
exit 1
