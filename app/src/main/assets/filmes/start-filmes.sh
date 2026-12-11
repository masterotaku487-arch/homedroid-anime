#!/bin/sh
set -eu

BRIDGE_LOG=/var/lib/filmes/bridge.log
: > "$BRIDGE_LOG"
node /var/lib/filmes/myliso-bridge.cjs >> "$BRIDGE_LOG" 2>&1 &
bridge_pid=$!

cleanup() {
  kill "$bridge_pid" 2>/dev/null || true
  wait "$bridge_pid" 2>/dev/null || true
}
trap cleanup INT TERM EXIT

exec /bin/busybox-extras httpd -f -p 8098 -h /var/lib/filmes
