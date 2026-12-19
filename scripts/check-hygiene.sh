#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "[hygiene] Scanning Git-tracked and candidate untracked files for secrets or private leaks..."

# Collect all files that would be visible to Git (tracked + untracked non-ignored)
mapfile_compat=()
while IFS= read -r line; do
  if [[ -n "$line" && -f "$line" ]]; then
    mapfile_compat+=("$line")
  fi
done < <(git ls-files --cached --others --exclude-standard)

if [[ ${#mapfile_compat[@]} -eq 0 ]]; then
  echo "[hygiene] No tracked/unignored files found."
  exit 0
fi

# 1. Forbidden file extensions / names
FORBIDDEN_FILES_REGEX='(^|/)\.env(\.|$)|\.p12$|\.pem$|\.key$|\.jsonl$|\.db$|\.sqlite|\.dmg$|\.exe$|\.AppImage$|(^|/)\.DS_Store$|^releases/.*\.zip$'
for f in "${mapfile_compat[@]}"; do
  if [[ "$f" != ".env.example" ]] && [[ "$f" =~ $FORBIDDEN_FILES_REGEX ]]; then
    echo "[hygiene][FAIL] Forbidden sensitive or runtime artifact file is not gitignored: $f" >&2
    exit 1
  fi
done

# 2. Content scan for API keys, private keys, personal macOS paths, and private LAN IPs
SECRET_PATTERNS=(
  'sk-[A-Za-z0-9]{20,}'
  'sk-ant-[A-Za-z0-9_-]{20,}'
  'AIzaSy[A-Za-z0-9_-]{33}'
  'ghp_[A-Za-z0-9]{30,}'
  '-----BEGIN (RSA |EC |OPENSSH |PRIVATE )?PRIVATE KEY-----'
  '/Users/[A-Za-z0-9._-]+/'
  '192\.168\.[0-9]{1,3}\.[0-9]{1,3}'
  '10\.254\.[0-9]{1,3}\.[0-9]{1,3}'
  'FUGUE_TELEMETRY_ADMIN_TOKEN'
  "FUGUE_TELEMETRY_(INGEST_KEY|ENDPOINT)[[:space:]]*[:=][[:space:]]*['\"]?[A-Za-z0-9_/:.-]{3,}"
  'private-telemetry'
)

for pattern in "${SECRET_PATTERNS[@]}"; do
  if grep -En -e "$pattern" "${mapfile_compat[@]}" | grep -v '^scripts/check-hygiene\.sh:' >/dev/null 2>&1; then
    echo "[hygiene][FAIL] Potential secret or private infrastructure literal matched pattern: $pattern" >&2
    grep -En -e "$pattern" "${mapfile_compat[@]}" | grep -v '^scripts/check-hygiene\.sh:' >&2
    exit 1
  fi
done

# 3. Verify Zero Local Build Artifacts on local workspace
for heavy_dir in "node_modules" "target" "dist"; do
  if [[ -d "$ROOT_DIR/$heavy_dir" ]]; then
    echo "[hygiene][WARN] Local build directory '$heavy_dir' detected at root (violates Zero Local Build Artifacts policy)." >&2
  fi
done

shopt -s nullglob
for stray_artifact in \
  "$ROOT_DIR"/releases/*.dmg \
  "$ROOT_DIR"/releases/*.zip \
  "$ROOT_DIR"/releases/*.exe \
  "$ROOT_DIR"/releases/*.AppImage \
  "$ROOT_DIR"/.DS_Store; do
  if [[ -e "$stray_artifact" ]]; then
    rel_artifact="${stray_artifact#"$ROOT_DIR"/}"
    echo "[hygiene][WARN] Stray local artifact '$rel_artifact' detected (keep workspace source-only)." >&2
  fi
done
shopt -u nullglob

echo "[hygiene][PASS] Checked ${#mapfile_compat[@]} public files — zero secrets, private IPs, or personal paths detected."
