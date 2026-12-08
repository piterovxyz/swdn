#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "usage: $0 <ssh-host> [args...]" >&2
  exit 1
fi

HOST="$1"
shift

REMOTE_DIR="${REMOTE_DIR:-/tmp/swdn-dev}"
SYNC_INTERVAL="${SYNC_INTERVAL:-1}"
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

if [[ ! $REMOTE_DIR =~ ^/tmp/[A-Za-z0-9_-][A-Za-z0-9._-]*$ ]]; then
  echo "bad REMOTE_DIR: $REMOTE_DIR" >&2
  exit 1
fi

SSH_OPTS="-o ControlMaster=auto -o ControlPath=/tmp/swdn-ssh-%C -o ControlPersist=60"
REMOTE_PATH='export PATH="$HOME/.bun/bin:$PATH"'
ARGS_Q=""
if [[ $# -gt 0 ]]; then
  ARGS_Q="$(printf ' %q' "$@")"
fi

prepare_remote_dir() {
  ssh $SSH_OPTS "$HOST" "mkdir -p -m 700 $REMOTE_DIR && [ ! -L $REMOTE_DIR ] && [ -O $REMOTE_DIR ] && chmod 700 $REMOTE_DIR"
}

sync_project() {
  rsync -az --delete --delay-updates --chmod=go-rwx \
    -e "ssh $SSH_OPTS" \
    --exclude .git \
    --exclude node_modules \
    --exclude .DS_Store \
    --exclude '.env' \
    --exclude '.env.*' \
    "$PROJECT_DIR/" "$HOST:$REMOTE_DIR/"
}

install_deps() {
  ssh -n $SSH_OPTS "$HOST" "$REMOTE_PATH && cd $REMOTE_DIR && bun install --frozen-lockfile"
}

lock_sum() {
  { cat "$PROJECT_DIR"/bun.lock* 2>/dev/null || true; } | cksum
}

prepare_remote_dir || { echo "unsafe or unavailable: $HOST:$REMOTE_DIR" >&2; exit 1; }

echo "syncing $PROJECT_DIR -> $HOST:$REMOTE_DIR"
LAST_LOCK="$(lock_sum)"
sync_project

echo "installing dependencies on $HOST"
install_deps

(
  while sleep "$SYNC_INTERVAL"; do
    sync_project || { echo "sync failed, retrying" >&2; continue; }
    now="$(lock_sum)"
    if [[ $now != "$LAST_LOCK" ]]; then
      install_deps && LAST_LOCK="$now"
    fi
  done
) &
SYNC_PID=$!
trap 'kill "$SYNC_PID" 2>/dev/null || true' EXIT

echo "starting daemon on $HOST (Ctrl+C to stop)"
ssh -t $SSH_OPTS "$HOST" "$REMOTE_PATH && cd $REMOTE_DIR && exec bun --watch index.ts $ARGS_Q"
