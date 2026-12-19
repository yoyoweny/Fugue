#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/.env.local"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Error: $ENV_FILE not found. Copy .env.example to .env.local and configure REMOTE_DEV_HOST." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

: "${REMOTE_DEV_HOST:?REMOTE_DEV_HOST must be set in .env.local}"
: "${REMOTE_DEV_USER:?REMOTE_DEV_USER must be set in .env.local}"
REMOTE_DEV_PORT="${REMOTE_DEV_PORT:-22}"
REMOTE_DEV_DIR="${REMOTE_DEV_DIR:-/opt/fugue}"

TARGET_HOST="$REMOTE_DEV_HOST"
if ! ssh -p "$REMOTE_DEV_PORT" -o BatchMode=yes -o ConnectTimeout=4 "${REMOTE_DEV_USER}@${TARGET_HOST}" "true" 2>/dev/null; then
  if [[ -n "${REMOTE_DEV_FALLBACK_HOST:-}" ]]; then
    echo "[remote-dev] Primary host unreachable, falling back to REMOTE_DEV_FALLBACK_HOST..."
    TARGET_HOST="$REMOTE_DEV_FALLBACK_HOST"
  fi
fi

SSH_CMD="ssh -p ${REMOTE_DEV_PORT} -o BatchMode=yes"

sync_sources() {
  echo "[remote-dev] Syncing pure source code to remote host:${REMOTE_DEV_DIR} ..."
  $SSH_CMD "${REMOTE_DEV_USER}@${TARGET_HOST}" "mkdir -p '${REMOTE_DEV_DIR}'"
  rsync -az --delete \
    -e "$SSH_CMD" \
    --exclude '.git/' \
    --exclude '.local/' \
    --exclude '.env' \
    --exclude '.env.*' \
    --exclude '!.env.example' \
    --exclude 'node_modules/' \
    --exclude 'dist/' \
    --exclude 'build/' \
    --exclude 'target/' \
    --exclude 'releases/' \
    --exclude '.trace/' \
    --exclude '*.db' \
    --exclude '*.sqlite*' \
    --exclude '*.tsbuildinfo' \
    --exclude '.DS_Store' \
    "$ROOT_DIR/" "${REMOTE_DEV_USER}@${TARGET_HOST}:${REMOTE_DEV_DIR}/"
  echo "[remote-dev] Source sync complete."
}

pull_lockfile() {
  if $SSH_CMD "${REMOTE_DEV_USER}@${TARGET_HOST}" "test -f '${REMOTE_DEV_DIR}/pnpm-lock.yaml'"; then
    rsync -az -e "$SSH_CMD" "${REMOTE_DEV_USER}@${TARGET_HOST}:${REMOTE_DEV_DIR}/pnpm-lock.yaml" "$ROOT_DIR/pnpm-lock.yaml"
  fi
}

run_remote() {
  local cmd="$*"
  $SSH_CMD "${REMOTE_DEV_USER}@${TARGET_HOST}" "set -e; source /etc/profile.d/mihomo-proxy.sh 2>/dev/null || true; cd '${REMOTE_DEV_DIR}'; ${cmd}"
}

ACTION="${1:-verify}"
shift || true

case "$ACTION" in
  sync)
    sync_sources
    ;;
  exec)
    sync_sources
    run_remote "$*"
    ;;
  verify)
    bash "$ROOT_DIR/scripts/check-hygiene.sh"
    node "$ROOT_DIR/scripts/check-structure.mjs"
    sync_sources
    run_remote "pnpm install && pnpm build && pnpm typecheck && pnpm test"
    pull_lockfile
    ;;
  *)
    echo "Usage: $0 {sync|verify|exec <command...>}" >&2
    exit 1
    ;;
esac
