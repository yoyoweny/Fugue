#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# Fugue Dedicated LAN Dual-VPS Build & Release Pipeline
# - Zero GitHub Actions minutes (builds natively on dedicated Windows & macOS
#   build hosts configured in untracked .env.local, then uploads verified
#   installers + differential .blockmap + latest*.yml to GitHub Releases).
# - Strictly keeps the local workspace 100% free of build artifacts (stages
#   all downloaded release assets under /tmp/fugue-pve-release).
# ============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/.env.local"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Error: $ENV_FILE not found. Copy .env.example to .env.local and configure build hosts." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

: "${WIN_BUILD_HOST:?WIN_BUILD_HOST must be set in .env.local}"
: "${WIN_BUILD_USER:?WIN_BUILD_USER must be set in .env.local}"
: "${MAC_BUILD_HOST:?MAC_BUILD_HOST must be set in .env.local}"
: "${MAC_BUILD_USER:?MAC_BUILD_USER must be set in .env.local}"

WIN_BUILD_DIR="${WIN_BUILD_DIR:-C:/fugue-build}"
MAC_BUILD_DIR="${MAC_BUILD_DIR:-fugue-build}"
STAGE_ROOT="/tmp/fugue-pve-release"
SSH_OPTS=(-n -T -o BatchMode=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3)

win_sftp_path() {
  local raw="$1"
  if [[ "$raw" =~ ^[A-Za-z]:/ ]]; then
    echo "/${raw}"
  else
    echo "$raw"
  fi
}

resolve_host() {
  local primary="$1"
  local fallback="${2:-}"
  local user="$3"
  if ssh "${SSH_OPTS[@]}" -o ConnectTimeout=4 "${user}@${primary}" "echo ok" >/dev/null 2>&1; then
    echo "$primary"
    return 0
  fi
  if [[ -n "$fallback" ]] && ssh "${SSH_OPTS[@]}" -o ConnectTimeout=4 "${user}@${fallback}" "echo ok" >/dev/null 2>&1; then
    echo "$fallback"
    return 0
  fi
  echo "Error: Neither ${primary} nor fallback ${fallback:-<none>} is reachable for ${user}." >&2
  return 1
}

run_win_ps() {
  local host="$1"
  local script="$2"
  local enc
  enc="$(python3 -c 'import sys,base64; print(base64.b64encode(sys.stdin.read().encode("utf-16le")).decode())' <<< "$script")"
  ssh "${SSH_OPTS[@]}" "${WIN_BUILD_USER}@${host}" "powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${enc}"
}

sync_to_mac() {
  local host="$1"
  echo "[pve-mac] Syncing pure source tree to ${MAC_BUILD_USER}@${host}:${MAC_BUILD_DIR} ..."
  ssh "${SSH_OPTS[@]}" "${MAC_BUILD_USER}@${host}" "mkdir -p '${MAC_BUILD_DIR}'"
  rsync -az --delete \
    -e "ssh -o BatchMode=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3" \
    --exclude '.git/' \
    --exclude '.local/' \
    --exclude '.env' \
    --exclude '.env.*' \
    --exclude '!.env.example' \
    --exclude 'node_modules/' \
    --exclude 'dist/' \
    --exclude 'dist-electron/' \
    --exclude 'release/' \
    --exclude 'releases/' \
    --exclude 'mobile/node_modules/' \
    --exclude 'mobile/android/' \
    --exclude 'mobile/ios/' \
    --exclude '.trace/' \
    --exclude '*.db' \
    --exclude '*.sqlite*' \
    --exclude '*.tsbuildinfo' \
    --exclude '.DS_Store' \
    "$ROOT_DIR/" "${MAC_BUILD_USER}@${host}:${MAC_BUILD_DIR}/"
}

sync_to_win() {
  local host="$1"
  echo "[pve-win] Syncing pure source archive to ${WIN_BUILD_USER}@${host}:${WIN_BUILD_DIR} ..."
  local tmp_tar="/tmp/fugue-src-sync-$$.tar.gz"
  COPYFILE_DISABLE=1 tar -czf "$tmp_tar" \
    --exclude='.git' \
    --exclude='./.local' \
    --exclude='./.env' \
    --exclude='./.env.*' \
    --exclude='node_modules' \
    --exclude='dist' \
    --exclude='dist-electron' \
    --exclude='apps/desktop/release' \
    --exclude='releases' \
    --exclude='mobile/android' \
    --exclude='mobile/ios' \
    --exclude='.trace' \
    --exclude='*.db' \
    --exclude='*.sqlite*' \
    --exclude='*.tsbuildinfo' \
    --exclude='.DS_Store' \
    -C "$ROOT_DIR" .
  scp -O -q -o BatchMode=yes "$tmp_tar" "${WIN_BUILD_USER}@${host}:fugue-src-sync.tar.gz"
  rm -f "$tmp_tar"
  run_win_ps "$host" "
    \$ErrorActionPreference = 'Stop'
    \$dir = '${WIN_BUILD_DIR}' -replace '/', '\\'
    New-Item -ItemType Directory -Force -Path \$dir | Out-Null
    Get-ChildItem -Path \$dir -Force | Where-Object { \$_.Name -notin @('node_modules', '.pnpm-store') } | ForEach-Object {
      if (\$_.Name -eq 'mobile') {
        Get-ChildItem -Path \$_.FullName -Force | Where-Object { \$_.Name -notin @('node_modules', 'android') } | Remove-Item -Recurse -Force
      } else {
        Remove-Item -Recurse -Force \$_.FullName
      }
    }
    \$tarFile = Join-Path \$HOME 'fugue-src-sync.tar.gz'
    & tar.exe -xzf \$tarFile -C \$dir
    Remove-Item -Force \$tarFile
  "
}

resolve_local_overlay_dir() {
  local raw="${FUGUE_BUILD_OVERLAY_DIR:-}"
  if [[ -z "$raw" ]]; then
    return 1
  fi
  local candidate="$raw"
  if [[ "$candidate" != /* ]]; then
    candidate="${ROOT_DIR}/${candidate}"
  fi
  if [[ -d "$candidate" ]]; then
    echo "$candidate"
    return 0
  fi
  return 1
}

sync_overlay_to_mac() {
  local host="$1"
  local local_dir
  if local_dir="$(resolve_local_overlay_dir)"; then
    echo "[pve-mac] Syncing optional private build overlay to ${MAC_BUILD_USER}@${host}:~/.fugue-build-overlay ..."
    ssh "${SSH_OPTS[@]}" "${MAC_BUILD_USER}@${host}" "rm -rf \"\$HOME/.fugue-build-overlay\" && mkdir -p \"\$HOME/.fugue-build-overlay\""
    rsync -az --delete \
      -e "ssh -o BatchMode=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3" \
      --exclude '.DS_Store' \
      "${local_dir}/" "${MAC_BUILD_USER}@${host}:.fugue-build-overlay/"
    echo "1"
  else
    ssh "${SSH_OPTS[@]}" "${MAC_BUILD_USER}@${host}" "rm -rf \"\$HOME/.fugue-build-overlay\""
    echo "0"
  fi
}

sync_overlay_to_win() {
  local host="$1"
  local local_dir
  if local_dir="$(resolve_local_overlay_dir)"; then
    echo "[pve-win] Syncing optional private build overlay to ${WIN_BUILD_USER}@${host} ..." >&2
    local tmp_tar="/tmp/fugue-overlay-sync-$$.tar.gz"
    COPYFILE_DISABLE=1 tar -czf "$tmp_tar" --exclude='.DS_Store' -C "$local_dir" .
    scp -O -q -o BatchMode=yes "$tmp_tar" "${WIN_BUILD_USER}@${host}:fugue-overlay-sync.tar.gz"
    rm -f "$tmp_tar"
    run_win_ps "$host" "
      \$ErrorActionPreference = 'Stop'
      \$ovDir = Join-Path \$env:TEMP 'fugue-build-overlay'
      if (Test-Path \$ovDir) { Remove-Item -Recurse -Force \$ovDir }
      New-Item -ItemType Directory -Force -Path \$ovDir | Out-Null
      \$tarFile = Join-Path \$HOME 'fugue-overlay-sync.tar.gz'
      & tar.exe -xzf \$tarFile -C \$ovDir
      Remove-Item -Force \$tarFile
    " >/dev/null
    echo "1"
  else
    run_win_ps "$host" "
      \$ovDir = Join-Path \$env:TEMP 'fugue-build-overlay'
      if (Test-Path \$ovDir) { Remove-Item -Recurse -Force \$ovDir }
    " >/dev/null
    echo "0"
  fi
}

cmd_status() {
  echo "=== [1/2] PVE macOS Build VPS (macOS + iOS) ==="
  local mac_host
  mac_host="$(resolve_host "$MAC_BUILD_HOST" "${MAC_BUILD_FALLBACK_HOST:-}" "$MAC_BUILD_USER")"
  ssh "${SSH_OPTS[@]}" "${MAC_BUILD_USER}@${mac_host}" '
    export PATH="$HOME/.local/bin:$HOME/.local/node-v22.14.0/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"
    echo "Host: $(hostname) ($(sw_vers -productName) $(sw_vers -productVersion), $(uname -m))"
    echo "Node: $(node -v 2>/dev/null || echo MISSING) | pnpm: $(pnpm -v 2>/dev/null || echo MISSING)"
    echo "notarytool: $(xcrun notarytool --version 2>/dev/null || echo MISSING)"
    echo "Xcode.app: $(ls -d /Applications/Xcode*.app 2>/dev/null || echo "NOT_INSTALLED (CLT only — macOS DMG ready; install Xcode.app for iOS IPA)")"
    echo "Codesign identities:"
    security find-identity -v -p codesigning 2>&1 || true
  '

  echo ""
  echo "=== [2/2] PVE Windows Build VPS (Windows + Android) ==="
  local win_host
  win_host="$(resolve_host "$WIN_BUILD_HOST" "${WIN_BUILD_FALLBACK_HOST:-}" "$WIN_BUILD_USER")"
  run_win_ps "$win_host" '
    $env:PATH = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + $env:PATH
    Write-Output ("Host: " + $env:COMPUTERNAME + " (" + $env:PROCESSOR_ARCHITECTURE + ")")
    Write-Output ("Node: " + (& node -v) + " | pnpm: " + (& pnpm -v) + " | Git: " + (& git --version))
    Write-Output ("JAVA_HOME: " + [Environment]::GetEnvironmentVariable("JAVA_HOME", "Machine"))
    Write-Output ("ANDROID_HOME: " + [Environment]::GetEnvironmentVariable("ANDROID_HOME", "Machine"))
    $sdkRoot = [Environment]::GetEnvironmentVariable("ANDROID_HOME", "Machine")
    Write-Output ("Android SDK 35 installed: " + (Test-Path "$sdkRoot\platforms\android-35"))
  '
}

cmd_build_win() {
  local win_host has_overlay
  win_host="$(resolve_host "$WIN_BUILD_HOST" "${WIN_BUILD_FALLBACK_HOST:-}" "$WIN_BUILD_USER")"
  sync_to_win "$win_host"
  has_overlay="$(sync_overlay_to_win "$win_host")"
  echo "[pve-win] Building Windows x64 Electron installer + differential .exe.blockmap ..."

  local copy_nm_b64 verify_b64 yml_b64
  copy_nm_b64="$(base64 <<'EOF' | tr -d '\n'
const fs = require('node:fs');
const path = require('node:path');
fs.cpSync(
  path.join(process.argv[2], 'node_modules'),
  path.resolve('apps/desktop/node_modules'),
  { recursive: true, dereference: true, force: true }
);
EOF
)"
  verify_b64="$(base64 <<'EOF' | tr -d '\n'
const s = require('node:sqlite');
const p = require('node:path');
const pty = require(p.join(process.argv[2], 'resources', 'app.asar', 'node_modules', '@lydell', 'node-pty'));
console.log('WIN_VERIFY_OK node=' + process.versions.node + ' sqlite=' + typeof s.DatabaseSync + ' pty=' + typeof pty.spawn);
EOF
)"
  yml_b64="$(base64 <<'EOF' | tr -d '\n'
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const version = process.env.PKG_VERSION;
const releaseDir = 'apps/desktop/release';
const exes = fs.readdirSync(releaseDir).filter((n) => n.toLowerCase().endsWith('.exe') && !n.includes('uninstaller')).sort();
const ebPkg = require.resolve('electron-builder/package.json', { paths: [process.cwd(), 'apps/desktop'] });
const { buildBlockMap } = createRequire(ebPkg)('app-builder-lib/out/targets/blockmap/blockmap');
(async () => {
  const entries = [];
  for (const fileName of exes) {
    const fullPath = path.join(releaseDir, fileName);
    const blockmapPath = fullPath + '.blockmap';
    if (!fs.existsSync(blockmapPath) || fs.statSync(blockmapPath).size === 0) {
      await buildBlockMap(fullPath, 'gzip', blockmapPath);
    }
    const buf = fs.readFileSync(fullPath);
    const blockMapSize = fs.statSync(blockmapPath).size;
    entries.push({ url: fileName, sha512: crypto.createHash('sha512').update(buf).digest('base64'), size: buf.length, blockMapSize });
  }
  const p0 = entries[0];
  const now = new Date().toISOString();
  const yml = [
    'version: ' + version,
    'files:',
    ...entries.flatMap((e) => ['  - url: ' + e.url, '    sha512: ' + e.sha512, '    size: ' + e.size, '    blockMapSize: ' + e.blockMapSize]),
    'path: ' + p0.url,
    'sha512: ' + p0.sha512,
    "releaseDate: '" + now + "'",
    ''
  ].join('\n');
  fs.writeFileSync(path.join(releaseDir, 'latest.yml'), yml, 'utf8');
  fs.writeFileSync(path.join(releaseDir, 'beta.yml'), yml, 'utf8');
})().catch((e) => { console.error(e); process.exit(1); });
EOF
)"

  run_win_ps "$win_host" "
    \$ErrorActionPreference = 'Stop'
    function Check-Exit([string]\$label) {
      if (\$LASTEXITCODE -ne 0) { throw \"[\$label] failed with exit code \$LASTEXITCODE\" }
    }
    \$env:PATH = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + \$env:PATH
    \$dir = '${WIN_BUILD_DIR}' -replace '/', '\\'
    Set-Location \$dir
    \$env:ELECTRON_SKIP_BINARY_DOWNLOAD = '1'
    \$env:FUGUE_CLOUD_SERVER_URL = '${FUGUE_CLOUD_SERVER_URL:-https://fugue-cloud.ravokitor.com}'
    if ('${has_overlay}' -eq '1') {
      \$env:FUGUE_BUILD_OVERLAY_DIR = Join-Path \$env:TEMP 'fugue-build-overlay'
      \$env:FUGUE_TELEMETRY_ENDPOINT = '${FUGUE_TELEMETRY_ENDPOINT:-}'
      \$env:FUGUE_TELEMETRY_INGEST_KEY = '${FUGUE_TELEMETRY_INGEST_KEY:-}'
    } else {
      Remove-Item Env:\FUGUE_BUILD_OVERLAY_DIR -ErrorAction SilentlyContinue
      Remove-Item Env:\FUGUE_TELEMETRY_ENDPOINT -ErrorAction SilentlyContinue
      Remove-Item Env:\FUGUE_TELEMETRY_INGEST_KEY -ErrorAction SilentlyContinue
    }
    \$env:ELECTRON_MIRROR = '${ELECTRON_MIRROR:-https://npmmirror.com/mirrors/electron/}'
    \$env:ELECTRON_BUILDER_BINARIES_MIRROR = '${ELECTRON_BUILDER_BINARIES_MIRROR:-https://npmmirror.com/mirrors/electron-builder-binaries/}'
    & pnpm install --frozen-lockfile --config.node-linker=hoisted; Check-Exit 'pnpm install'
    & pnpm build; Check-Exit 'pnpm build'
    & pnpm --filter @fugue/desktop bundle:daemon; Check-Exit 'bundle:daemon'
    \$ovCleanup = Join-Path \$env:TEMP 'fugue-build-overlay'
    if (Test-Path \$ovCleanup) { Remove-Item -Recurse -Force \$ovCleanup }

    \$ver = (& node -p \"require('./apps/desktop/package.json').version\").Trim(); Check-Exit 'read version'
    \$elecVer = (& node -p \"require('./node_modules/electron/package.json').version\").Trim(); Check-Exit 'read electronVersion'
    \$stageDir = Join-Path \$env:TEMP 'fugue-desktop-prod'
    if (Test-Path \$stageDir) { Remove-Item -Recurse -Force \$stageDir }
    & pnpm --config.node-linker=hoisted --filter @fugue/desktop --prod --legacy deploy \$stageDir; Check-Exit 'pnpm deploy'
    if (Test-Path 'apps\desktop\node_modules') { Remove-Item -Recurse -Force 'apps\desktop\node_modules' }
    if (Test-Path 'apps\desktop\release') { Remove-Item -Recurse -Force 'apps\desktop\release' }
    New-Item -ItemType Directory -Force -Path 'apps\desktop\node_modules' | Out-Null
    \$copyScript = Join-Path \$env:TEMP 'fugue-copy-nm.cjs'
    [System.IO.File]::WriteAllBytes(\$copyScript, [System.Convert]::FromBase64String('${copy_nm_b64}'))
    & node \$copyScript \$stageDir; Check-Exit 'copy node_modules'
    if (Test-Path 'apps\desktop\node_modules\.bin') { Remove-Item -Recurse -Force 'apps\desktop\node_modules\.bin' }
    Remove-Item -Recurse -Force \$stageDir

    Push-Location 'apps\desktop'
    \$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
    & ..\..\node_modules\.bin\electron-builder.cmd --win --x64 --publish never \"--config.electronVersion=\$elecVer\"; Check-Exit 'electron-builder'
    Pop-Location

    \$verifyScript = Join-Path \$env:TEMP 'fugue-win-verify.cjs'
    [System.IO.File]::WriteAllBytes(\$verifyScript, [System.Convert]::FromBase64String('${verify_b64}'))
    \$env:ELECTRON_RUN_AS_NODE = '1'
    & \"\$dir\apps\desktop\release\win-unpacked\Fugue.exe\" \$verifyScript \"\$dir\apps\desktop\release\win-unpacked\"; Check-Exit 'win-verify'
    Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

    \$ymlScript = Join-Path \$env:TEMP 'fugue-win-yml.cjs'
    [System.IO.File]::WriteAllBytes(\$ymlScript, [System.Convert]::FromBase64String('${yml_b64}'))
    \$env:PKG_VERSION = \$ver
    & node \$ymlScript; Check-Exit 'win-yml'
  "

  mkdir -p "${STAGE_ROOT}/win-x64"
  rm -rf "${STAGE_ROOT}/win-x64/"*
  local ver
  ver="$(python3 -c 'import json; print(json.load(open("'"$ROOT_DIR"'/apps/desktop/package.json"))["version"])')"
  for asset in "Fugue-${ver}-x64-setup.exe" "Fugue-${ver}-x64-setup.exe.blockmap" "latest.yml" "beta.yml"; do
    scp -O -q -o BatchMode=yes "${WIN_BUILD_USER}@${win_host}:${WIN_BUILD_DIR}/apps/desktop/release/${asset}" "${STAGE_ROOT}/win-x64/${asset}"
  done
  echo "[pve-win] Windows artifacts staged cleanly in ${STAGE_ROOT}/win-x64:"
  ls -lh "${STAGE_ROOT}/win-x64"
}

cmd_build_android() {
  local win_host has_overlay
  win_host="$(resolve_host "$WIN_BUILD_HOST" "${WIN_BUILD_FALLBACK_HOST:-}" "$WIN_BUILD_USER")"
  sync_to_win "$win_host"
  has_overlay="$(sync_overlay_to_win "$win_host" | tail -n 1 | tr -d '\r')"
  echo "[pve-win] Building Fugue Go Android Release APK via Gradle ..."
  run_win_ps "$win_host" "
    \$ErrorActionPreference = 'Stop'
    function Check-Exit([string]\$label) {
      if (\$LASTEXITCODE -ne 0) { throw \"[\$label] failed with exit code \$LASTEXITCODE\" }
    }
    \$env:PATH = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + \$env:PATH
    \$env:JAVA_HOME = [Environment]::GetEnvironmentVariable('JAVA_HOME', 'Machine')
    \$env:ANDROID_HOME = [Environment]::GetEnvironmentVariable('ANDROID_HOME', 'Machine')
    \$env:ANDROID_SDK_ROOT = \$env:ANDROID_HOME
    \$env:CI = '1'
    \$env:EXPO_PUBLIC_FUGUE_CLOUD_SERVER_URL = '${FUGUE_CLOUD_SERVER_URL:-https://fugue-cloud.ravokitor.com}'
    \$signingKeys = @(
      'FUGUE_ANDROID_STORE_FILE',
      'FUGUE_ANDROID_STORE_PASSWORD',
      'FUGUE_ANDROID_KEY_ALIAS',
      'FUGUE_ANDROID_KEY_PASSWORD'
    )
    foreach (\$k in \$signingKeys) {
      Remove-Item ('Env:' + \$k) -ErrorAction SilentlyContinue
    }
    \$signingEnvPath = 'C:\BuildTools\fugue-signing\android-signing.env'
    \$useReleaseSigning = \$false
    if (Test-Path \$signingEnvPath) {
      foreach (\$rawLine in (Get-Content -Path \$signingEnvPath -Encoding UTF8)) {
        \$line = \$rawLine.Trim()
        if ((-not \$line) -or \$line.StartsWith('#')) { continue }
        \$eqIdx = \$line.IndexOf('=')
        if (\$eqIdx -le 0) { continue }
        \$k = \$line.Substring(0, \$eqIdx).Trim()
        \$v = \$line.Substring(\$eqIdx + 1).Trim()
        if (\$v.Length -ge 2) {
          if ((\$v.StartsWith([char]34) -and \$v.EndsWith([char]34)) -or (\$v.StartsWith([char]39) -and \$v.EndsWith([char]39))) {
            \$v = \$v.Substring(1, \$v.Length - 2)
          }
        }
        if (\$signingKeys -contains \$k) {
          [Environment]::SetEnvironmentVariable(\$k, \$v, 'Process')
        }
      }
      foreach (\$k in \$signingKeys) {
        if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable(\$k, 'Process'))) {
          throw (\"[pve-win] Missing required key \" + \$k + \" in \" + \$signingEnvPath)
        }
      }
      if (-not (Test-Path \$env:FUGUE_ANDROID_STORE_FILE)) {
        throw (\"[pve-win] Configured Android keystore not found: \" + \$env:FUGUE_ANDROID_STORE_FILE)
      }
      \$useReleaseSigning = \$true
      Write-Output (\"[pve-win] Loaded Android release signing config from \" + \$signingEnvPath + \" (alias=\" + \$env:FUGUE_ANDROID_KEY_ALIAS + \")\")
    } else {
      Write-Output (\"[pve-win] No Android release signing config at \" + \$signingEnvPath + \"; building with debug signing.\")
    }
    if ('${has_overlay}' -eq '1') {
      \$env:FUGUE_BUILD_OVERLAY_DIR = Join-Path \$env:TEMP 'fugue-build-overlay'
      \$env:FUGUE_TELEMETRY_ENDPOINT = '${FUGUE_TELEMETRY_ENDPOINT:-}'
      \$env:FUGUE_TELEMETRY_INGEST_KEY = '${FUGUE_TELEMETRY_INGEST_KEY:-}'
    } else {
      Remove-Item Env:\FUGUE_BUILD_OVERLAY_DIR -ErrorAction SilentlyContinue
      Remove-Item Env:\FUGUE_TELEMETRY_ENDPOINT -ErrorAction SilentlyContinue
      Remove-Item Env:\FUGUE_TELEMETRY_INGEST_KEY -ErrorAction SilentlyContinue
    }
    \$dir = ('${WIN_BUILD_DIR}' -replace '/', '\\') + '\mobile'
    Set-Location \$dir
    \$pkgHash = (Get-FileHash -Algorithm SHA256 'package.json').Hash
    \$depsStamp = 'node_modules\.fugue-deps-hash'
    \$prevPkgHash = if (Test-Path \$depsStamp) { (Get-Content -Raw \$depsStamp).Trim() } else { '' }
    if ((-not (Test-Path 'node_modules\expo')) -or (\$pkgHash -ne \$prevPkgHash)) {
      & npm.cmd install --legacy-peer-deps --no-audit --no-fund; Check-Exit 'npm install'
      New-Item -ItemType Directory -Force -Path 'node_modules' | Out-Null
      Set-Content -Path \$depsStamp -Value \$pkgHash -Encoding ASCII
    }
    & npx.cmd expo prebuild --platform android; Check-Exit 'expo prebuild'
    \$manifestPath = 'android\app\src\main\AndroidManifest.xml'
    \$needsCleartext = (\$env:EXPO_PUBLIC_FUGUE_CLOUD_SERVER_URL -like 'http://*') -or (\$env:FUGUE_TELEMETRY_ENDPOINT -like 'http://*')
    if ((\$needsCleartext) -and (Test-Path \$manifestPath)) {
      \$mText = Get-Content -Path \$manifestPath -Raw
      if (\$mText -notmatch 'usesCleartextTraffic') {
        \$mText = \$mText -replace '<application\b', '<application android:usesCleartextTraffic=\"true\"'
        Set-Content -Path \$manifestPath -Value \$mText -Encoding UTF8
      }
    }
    \$gwp = 'android\gradle\wrapper\gradle-wrapper.properties'
    if (Test-Path \$gwp) {
      \$gwpLines = (Get-Content \$gwp) | ForEach-Object {
        if (\$_.StartsWith('distributionUrl=')) {
          \$_.Replace('services.gradle.org/distributions', 'mirrors.cloud.tencent.com/gradle')
        } elseif (\$_.StartsWith('networkTimeout=')) {
          'networkTimeout=60000'
        } else {
          \$_
        }
      }
      Set-Content -Path \$gwp -Value \$gwpLines -Encoding ASCII
    }
    \$sdkForward = \$env:ANDROID_HOME.Replace([char]92, '/')
    Set-Content -Path 'android\local.properties' -Value ('sdk.dir=' + \$sdkForward) -Encoding ASCII
    \$newArchVal = (& node -p \"String(Boolean(require('./app.json').expo.newArchEnabled))\").Trim()
    if (Test-Path 'android\gradle.properties') {
      \$gp = (Get-Content 'android\gradle.properties') | Where-Object { -not \$_.StartsWith('org.gradle.jvmargs=') -and -not \$_.StartsWith('newArchEnabled=') }
      \$gp += ('newArchEnabled=' + \$newArchVal)
      \$gp += 'org.gradle.jvmargs=-Xmx4096m -XX:MaxMetaspaceSize=1024m -Dfile.encoding=UTF-8'
      Set-Content -Path 'android\gradle.properties' -Value \$gp -Encoding ASCII
    }
    Remove-Item -Recurse -Force 'android\app\build\generated\assets\createBundleReleaseJsAndAssets' -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force 'android\app\build\intermediates\assets\release' -ErrorAction SilentlyContinue
    Push-Location 'android'
    & .\gradlew.bat assembleRelease --no-daemon -PreactNativeArchitectures=arm64-v8a; Check-Exit 'gradlew assembleRelease'
    Pop-Location
    if (\$useReleaseSigning) {
      \$apkOut = 'android\app\build\outputs\apk\release\app-release.apk'
      if (-not (Test-Path \$apkOut)) {
        throw (\"[pve-win] Expected release APK missing: \" + \$apkOut)
      }
      \$apksigner = Get-ChildItem -Path (Join-Path \$env:ANDROID_HOME 'build-tools') -Filter 'apksigner.bat' -Recurse -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending |
        Select-Object -First 1
      if (-not \$apksigner) {
        throw (\"[pve-win] apksigner.bat not found under \" + \$env:ANDROID_HOME + \"\build-tools; cannot verify release APK signature.\")
      }
      Write-Output (\"[pve-win] Verifying Android release APK signature via \" + \$apksigner.FullName + \" ...\")
      \$prevEap = \$ErrorActionPreference
      \$ErrorActionPreference = 'Continue'
      \$sigLines = & \$apksigner.FullName verify --print-certs \$apkOut 2>&1
      \$sigExit = \$LASTEXITCODE
      \$ErrorActionPreference = \$prevEap
      \$sigText = (\$sigLines | Out-String)
      if (\$sigExit -ne 0) {
        throw (\"[pve-win] apksigner verify failed (exit \" + \$sigExit + \"): \" + \$sigText)
      }
      if (\$sigText -match 'CN=Android Debug') {
        throw (\"[pve-win] Release APK is signed with Android Debug certificate; aborting!\" + [Environment]::NewLine + \$sigText)
      }
      if (\$sigText -notmatch 'Signer #1 certificate DN:') {
        throw (\"[pve-win] apksigner output missing signer certificate DN; aborting!\" + [Environment]::NewLine + \$sigText)
      }
      Write-Output \$sigText.Trim()
    }
    \$ovCleanup = Join-Path \$env:TEMP 'fugue-build-overlay'
    if (Test-Path \$ovCleanup) { Remove-Item -Recurse -Force \$ovCleanup }
  "
  mkdir -p "${STAGE_ROOT}/android"
  local ver
  ver="$(python3 -c 'import json; print(json.load(open("'"$ROOT_DIR"'/mobile/package.json"))["version"])')"
  scp -O -q -o BatchMode=yes \
    "${WIN_BUILD_USER}@${win_host}:${WIN_BUILD_DIR}/mobile/android/app/build/outputs/apk/release/app-release.apk" \
    "${STAGE_ROOT}/android/Fugue-Go-v${ver}-android.apk"
  echo "[pve-win] Android APK staged cleanly in ${STAGE_ROOT}/android:"
  ls -lh "${STAGE_ROOT}/android"
}

cmd_build_ios() {
  local mac_host has_overlay
  mac_host="$(resolve_host "$MAC_BUILD_HOST" "${MAC_BUILD_FALLBACK_HOST:-}" "$MAC_BUILD_USER")"
  echo "[pve-mac] Syncing pure source tree to ${MAC_BUILD_USER}@${mac_host}:${MAC_BUILD_DIR} (preserving mobile/node_modules & mobile/ios) ..."
  ssh "${SSH_OPTS[@]}" "${MAC_BUILD_USER}@${mac_host}" "mkdir -p '${MAC_BUILD_DIR}'"
  rsync -az --delete \
    -e "ssh -o BatchMode=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3" \
    --exclude '.git/' \
    --exclude '.local/' \
    --exclude '.env' \
    --exclude '.env.*' \
    --exclude '!.env.example' \
    --exclude 'node_modules/' \
    --exclude 'dist/' \
    --exclude 'dist-electron/' \
    --exclude 'release/' \
    --exclude 'releases/' \
    --exclude 'mobile/node_modules/' \
    --exclude 'mobile/android/' \
    --exclude 'mobile/ios/' \
    --exclude '.trace/' \
    --exclude '*.db' \
    --exclude '*.sqlite*' \
    --exclude '*.tsbuildinfo' \
    --exclude '.DS_Store' \
    "$ROOT_DIR/" "${MAC_BUILD_USER}@${mac_host}:${MAC_BUILD_DIR}/"
  has_overlay="$(sync_overlay_to_mac "$mac_host" | tail -n 1)"

  echo "[pve-mac] Building Fugue Go iOS Release device bundle via Xcode ..."
  ssh "${SSH_OPTS[@]}" "${MAC_BUILD_USER}@${mac_host}" "
    set -euo pipefail
    export GEM_HOME=\"\$HOME/.local/conda-ruby/share/rubygems\"
    export GEM_PATH=\"\$HOME/.local/conda-ruby/share/rubygems\"
    export PATH=\"\$HOME/.local/conda-ruby/share/rubygems/bin:\$HOME/.local/conda-ruby/bin:\$HOME/.local/bin:\$HOME/.local/node-v22.14.0/bin:/usr/local/bin:/opt/homebrew/bin:\$PATH\"
    export LANG=en_US.UTF-8
    export LC_ALL=en_US.UTF-8
    export CI=1
    export NODE_BINARY=\"\$(command -v node)\"
    export EXPO_PUBLIC_FUGUE_CLOUD_SERVER_URL='${FUGUE_CLOUD_SERVER_URL:-https://fugue-cloud.ravokitor.com}'
    if [[ '${has_overlay}' == '1' ]]; then
      export FUGUE_BUILD_OVERLAY_DIR=\"\$HOME/.fugue-build-overlay\"
      export FUGUE_TELEMETRY_ENDPOINT='${FUGUE_TELEMETRY_ENDPOINT:-}'
      export FUGUE_TELEMETRY_INGEST_KEY='${FUGUE_TELEMETRY_INGEST_KEY:-}'
    else
      unset FUGUE_BUILD_OVERLAY_DIR FUGUE_TELEMETRY_ENDPOINT FUGUE_TELEMETRY_INGEST_KEY
    fi
    cd '${MAC_BUILD_DIR}/mobile'
    PKG_HASH=\"\$(shasum -a 256 package.json | awk '{print \$1}')\"
    NATIVE_HASH=\"\$(cat package.json app.json | shasum -a 256 | awk '{print \$1}')\"
    PREV_PKG_HASH=\"\$(cat node_modules/.fugue-deps-hash 2>/dev/null || true)\"
    if [[ ! -d node_modules/expo || \"\$PKG_HASH\" != \"\$PREV_PKG_HASH\" ]]; then
      npm install --legacy-peer-deps --no-audit --no-fund
      mkdir -p node_modules && printf '%s' \"\$PKG_HASH\" > node_modules/.fugue-deps-hash
    fi
    WITH_XCODE=\"\$HOME/apple-build/bin/with-xcode\"
    if [[ ! -x \"\$WITH_XCODE\" ]]; then
      WITH_XCODE=''
    fi
    PREV_NATIVE_HASH=\"\$(cat ios/.fugue-native-hash 2>/dev/null || true)\"
    if [[ ! -f ios/Podfile.lock || \"\$NATIVE_HASH\" != \"\$PREV_NATIVE_HASH\" || \"\${FORCE_IOS_PREBUILD:-0}\" == \"1\" ]]; then
      rm -rf ios
      npx expo prebuild --platform ios --no-install
      if ! curl -sf http://127.0.0.1:18999/CocoaPods-version.yml >/dev/null 2>&1; then
        python3 -c '
import http.server, socketserver, urllib.request
class S(socketserver.ThreadingMixIn, http.server.HTTPServer): daemon_threads = True
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        u = ("https://gcore.jsdelivr.net/cocoa" if self.path.startswith("/Specs/") else "https://cdn.cocoapods.org") + self.path
        try:
            with urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "CocoaPods-Relay/1.0"}), timeout=20) as r:
                b = r.read(); self.send_response(r.status); self.send_header("Content-Type", r.headers.get("Content-Type", "application/octet-stream")); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
        except Exception as e:
            m = str(e).encode(); self.send_response(502); self.send_header("Content-Length", str(len(m))); self.end_headers(); self.wfile.write(m)
S(("127.0.0.1", 18999), H).serve_forever()
' >/tmp/cocoapods-cdn-relay.log 2>&1 &
        sleep 1
      fi
      {
        printf 'source \"%s\"\n' 'http://127.0.0.1:18999/'
        cat ios/Podfile
      } > ios/Podfile.tmp && mv ios/Podfile.tmp ios/Podfile
      rm -rf \"\$HOME/.cocoapods/repos/trunk\" \"\$HOME/.cocoapods/repos/jsdelivr-cocoa\"
      (
        cd ios
        \$WITH_XCODE pod install
      )
      printf '%s' \"\$NATIVE_HASH\" > ios/.fugue-native-hash
    fi
    (
      cd ios
      PREV_POD_HASH=\"\$(cat /tmp/fugue-ios-sym/.fugue-pods-hash 2>/dev/null || true)\"
      if [[ ! -f /tmp/fugue-ios-sym/Release-iphoneos/libPods-FugueGo.a || \"\$NATIVE_HASH\" != \"\$PREV_POD_HASH\" || \"\${FORCE_IOS_PREBUILD:-0}\" == \"1\" ]]; then
        \$WITH_XCODE xcodebuild \
          -project Pods/Pods.xcodeproj \
          -target Pods-FugueGo \
          -configuration Release \
          -sdk iphoneos \
          ARCHS=arm64 \
          ONLY_ACTIVE_ARCH=NO \
          SYMROOT=/tmp/fugue-ios-sym \
          BUILD_DIR=/tmp/fugue-ios-sym \
          CODE_SIGNING_ALLOWED=NO \
          CODE_SIGNING_REQUIRED=NO \
          CODE_SIGN_IDENTITY=\"\" \
          COMPILER_INDEX_STORE_ENABLE=NO \
          build
        mkdir -p /tmp/fugue-ios-sym && printf '%s' \"\$NATIVE_HASH\" > /tmp/fugue-ios-sym/.fugue-pods-hash
      fi
      HAS_IOS_SIM_RUNTIME=0
      if \$WITH_XCODE xcrun simctl list runtimes 2>/dev/null | grep -qE '^iOS '; then
        HAS_IOS_SIM_RUNTIME=1
      fi
      APPICON_ARG='ASSETCATALOG_COMPILER_APPICON_NAME=AppIcon'
      /usr/libexec/PlistBuddy -c 'Delete :NSAppTransportSecurity' FugueGo/Info.plist 2>/dev/null || true
      /usr/libexec/PlistBuddy -c 'Add :NSAppTransportSecurity dict' FugueGo/Info.plist
      /usr/libexec/PlistBuddy -c 'Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true' FugueGo/Info.plist
      if [[ \"\$HAS_IOS_SIM_RUNTIME\" == \"0\" ]]; then
        /usr/libexec/PlistBuddy -c 'Delete :UILaunchStoryboardName' FugueGo/Info.plist 2>/dev/null || true
        /usr/libexec/PlistBuddy -c 'Delete :UILaunchScreen' FugueGo/Info.plist 2>/dev/null || true
        /usr/libexec/PlistBuddy -c 'Add :UILaunchScreen dict' FugueGo/Info.plist
        grep -vE 'SplashScreen\.storyboard|Images\.xcassets' FugueGo.xcodeproj/project.pbxproj > FugueGo.xcodeproj/project.pbxproj.tmp
        mv FugueGo.xcodeproj/project.pbxproj.tmp FugueGo.xcodeproj/project.pbxproj
        APPICON_ARG='ASSETCATALOG_COMPILER_APPICON_NAME='
      fi
      \$WITH_XCODE xcodebuild \
        -project FugueGo.xcodeproj \
        -target FugueGo \
        -configuration Release \
        -sdk iphoneos \
        ARCHS=arm64 \
        ONLY_ACTIVE_ARCH=NO \
        SYMROOT=/tmp/fugue-ios-sym \
        BUILD_DIR=/tmp/fugue-ios-sym \
        CODE_SIGNING_ALLOWED=NO \
        CODE_SIGNING_REQUIRED=NO \
        CODE_SIGN_IDENTITY=\"\" \
        COMPILER_INDEX_STORE_ENABLE=NO \
        \"\$APPICON_ARG\" \
        build
      if [[ \"\$HAS_IOS_SIM_RUNTIME\" == \"0\" ]]; then
        APP_OUT='/tmp/fugue-ios-sym/Release-iphoneos/FugueGo.app'
        /usr/bin/sips -z 120 120 ../assets/icon.png --out \"\$APP_OUT/AppIcon60x60@2x.png\" >/dev/null
        /usr/bin/sips -z 180 180 ../assets/icon.png --out \"\$APP_OUT/AppIcon60x60@3x.png\" >/dev/null
        /usr/bin/sips -z 152 152 ../assets/icon.png --out \"\$APP_OUT/AppIcon76x76@2x~ipad.png\" >/dev/null
        /usr/bin/sips -z 167 167 ../assets/icon.png --out \"\$APP_OUT/AppIcon83.5x83.5@2x~ipad.png\" >/dev/null
        /usr/libexec/PlistBuddy -c 'Delete :CFBundleIcons' \"\$APP_OUT/Info.plist\" 2>/dev/null || true
        /usr/libexec/PlistBuddy -c 'Add :CFBundleIcons dict' \"\$APP_OUT/Info.plist\"
        /usr/libexec/PlistBuddy -c 'Add :CFBundleIcons:CFBundlePrimaryIcon dict' \"\$APP_OUT/Info.plist\"
        /usr/libexec/PlistBuddy -c 'Add :CFBundleIcons:CFBundlePrimaryIcon:CFBundleIconFiles array' \"\$APP_OUT/Info.plist\"
        /usr/libexec/PlistBuddy -c 'Add :CFBundleIcons:CFBundlePrimaryIcon:CFBundleIconFiles:0 string AppIcon60x60' \"\$APP_OUT/Info.plist\"
        /usr/libexec/PlistBuddy -c 'Delete :CFBundleIcons~ipad' \"\$APP_OUT/Info.plist\" 2>/dev/null || true
        /usr/libexec/PlistBuddy -c 'Add :CFBundleIcons~ipad dict' \"\$APP_OUT/Info.plist\"
        /usr/libexec/PlistBuddy -c 'Add :CFBundleIcons~ipad:CFBundlePrimaryIcon dict' \"\$APP_OUT/Info.plist\"
        /usr/libexec/PlistBuddy -c 'Add :CFBundleIcons~ipad:CFBundlePrimaryIcon:CFBundleIconFiles array' \"\$APP_OUT/Info.plist\"
        /usr/libexec/PlistBuddy -c 'Add :CFBundleIcons~ipad:CFBundlePrimaryIcon:CFBundleIconFiles:0 string AppIcon60x60' \"\$APP_OUT/Info.plist\"
        /usr/libexec/PlistBuddy -c 'Add :CFBundleIcons~ipad:CFBundlePrimaryIcon:CFBundleIconFiles:1 string AppIcon76x76' \"\$APP_OUT/Info.plist\"
        /usr/libexec/PlistBuddy -c 'Add :CFBundleIcons~ipad:CFBundlePrimaryIcon:CFBundleIconFiles:2 string AppIcon83.5x83.5' \"\$APP_OUT/Info.plist\"
      fi
    )
    rm -rf \"\$HOME/.fugue-build-overlay\"
    rm -f /tmp/fugue-ios-unsigned.tar.gz
    COPYFILE_DISABLE=1 tar -czf /tmp/fugue-ios-unsigned.tar.gz -C /tmp/fugue-ios-sym/Release-iphoneos FugueGo.app
  "
  mkdir -p "${STAGE_ROOT}/ios"
  rm -rf "${STAGE_ROOT}/ios/"*
  scp -q -o BatchMode=yes "${MAC_BUILD_USER}@${mac_host}:/tmp/fugue-ios-unsigned.tar.gz" "${STAGE_ROOT}/ios/fugue-ios-unsigned.tar.gz"
  tar -xzf "${STAGE_ROOT}/ios/fugue-ios-unsigned.tar.gz" -C "${STAGE_ROOT}/ios"
  rm -f "${STAGE_ROOT}/ios/fugue-ios-unsigned.tar.gz"
  echo "[pve-mac] iOS unsigned device app staged cleanly in ${STAGE_ROOT}/ios/FugueGo.app"
}

cmd_build_mac() {
  local target_arch="${1:-arm64}"
  local mac_host has_overlay
  mac_host="$(resolve_host "$MAC_BUILD_HOST" "${MAC_BUILD_FALLBACK_HOST:-}" "$MAC_BUILD_USER")"
  sync_to_mac "$mac_host"
  has_overlay="$(sync_overlay_to_mac "$mac_host" | tail -n 1)"
  echo "[pve-mac] Building macOS (${target_arch}) Electron installer + .zip.blockmap ..."
  ssh "${SSH_OPTS[@]}" "${MAC_BUILD_USER}@${mac_host}" "
    set -euo pipefail
    export PATH=\"\$HOME/.local/bin:\$HOME/.local/node-v22.14.0/bin:/usr/local/bin:/opt/homebrew/bin:\$PATH\"
    if [[ -f \"\$HOME/.fugue-signing.env\" ]]; then
      set -a
      source \"\$HOME/.fugue-signing.env\"
      set +a
    fi
    cd '${MAC_BUILD_DIR}'
    export FUGUE_CLOUD_SERVER_URL='${FUGUE_CLOUD_SERVER_URL:-https://fugue-cloud.ravokitor.com}'
    if [[ '${has_overlay}' == '1' ]]; then
      export FUGUE_BUILD_OVERLAY_DIR=\"\$HOME/.fugue-build-overlay\"
      export FUGUE_TELEMETRY_ENDPOINT='${FUGUE_TELEMETRY_ENDPOINT:-}'
      export FUGUE_TELEMETRY_INGEST_KEY='${FUGUE_TELEMETRY_INGEST_KEY:-}'
    else
      unset FUGUE_BUILD_OVERLAY_DIR FUGUE_TELEMETRY_ENDPOINT FUGUE_TELEMETRY_INGEST_KEY
    fi
    export ELECTRON_MIRROR='${ELECTRON_MIRROR:-https://npmmirror.com/mirrors/electron/}'
    export ELECTRON_BUILDER_BINARIES_MIRROR='${ELECTRON_BUILDER_BINARIES_MIRROR:-https://npmmirror.com/mirrors/electron-builder-binaries/}'
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile --config.node-linker=hoisted
    pnpm build
    pnpm --filter @fugue/desktop bundle:daemon
    rm -rf \"\$HOME/.fugue-build-overlay\"

    PKG_VERSION=\"\$(node -p \"require('./apps/desktop/package.json').version\")\"
    ELECTRON_VERSION=\"\$(node -p \"require('./node_modules/electron/package.json').version\")\"
    TARGET_ARCH='${target_arch}'

    STAGE_DIR=\"/tmp/fugue-desktop-prod\"
    rm -rf \"\$STAGE_DIR\" apps/desktop/node_modules apps/desktop/release
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm --config.node-linker=hoisted --filter @fugue/desktop --prod --legacy deploy \"\$STAGE_DIR\"
    rm -rf \"\$STAGE_DIR/node_modules/.bin\"
    mkdir -p apps/desktop/node_modules
    cp -RLp \"\$STAGE_DIR/node_modules/.\" apps/desktop/node_modules/
    rm -rf \"\$STAGE_DIR\"

    TARGET_PTY_PKG=\"@lydell/node-pty-darwin-\${TARGET_ARCH}\"
    TARGET_PTY_DIR=\"apps/desktop/node_modules/\${TARGET_PTY_PKG}\"
    for other_arch in arm64 x64; do
      if [[ \"\$other_arch\" != \"\$TARGET_ARCH\" ]]; then
        rm -rf \"apps/desktop/node_modules/@lydell/node-pty-darwin-\${other_arch}\"
      fi
    done
    if [[ ! -d \"\$TARGET_PTY_DIR\" ]]; then
      PTY_OPT_VER=\"\$(node -p \"require('./apps/desktop/node_modules/@lydell/node-pty/package.json').optionalDependencies['\${TARGET_PTY_PKG}'] || ''\")\"
      PACK_TMP=\"/tmp/fugue-pty-pack\"
      rm -rf \"\$PACK_TMP\" && mkdir -p \"\$PACK_TMP\" \"\$TARGET_PTY_DIR\"
      TARBALL=\"\$(cd \"\$PACK_TMP\" && npm pack \"\${TARGET_PTY_PKG}@\${PTY_OPT_VER}\" --silent | tail -n 1)\"
      tar -xzf \"\${PACK_TMP}/\${TARBALL}\" --strip-components=1 -C \"\$TARGET_PTY_DIR\"
      rm -rf \"\$PACK_TMP\"
    fi
    find apps/desktop/node_modules/@lydell -name 'spawn-helper' -exec chmod +x {} + 2>/dev/null || true

    USE_SIGNING_WRAPPER=0
    if [[ -n \"\${MAC_SIGNING_WRAPPER:-}\" && -x \"\${MAC_SIGNING_WRAPPER}\" && -n \"\${MAC_SIGNING_KEYCHAIN:-}\" && -f \"\${MAC_SIGNING_KEYCHAIN}\" ]]; then
      KEYCHAIN_IDENTITIES=\"\$(security find-identity -v -p codesigning \"\$MAC_SIGNING_KEYCHAIN\" 2>/dev/null || true)\"
      if grep -q 'Developer ID Application' <<< \"\$KEYCHAIN_IDENTITIES\"; then
        USE_SIGNING_WRAPPER=1
      fi
    fi

    if [[ \"\$USE_SIGNING_WRAPPER\" != '1' && -n \"\${KEYCHAIN_PASSWORD:-}\" ]]; then
      security unlock-keychain -p \"\$KEYCHAIN_PASSWORD\" \"\$HOME/Library/Keychains/login.keychain-db\" 2>/dev/null || true
    fi

    (
      cd apps/desktop
      if [[ \"\$USE_SIGNING_WRAPPER\" == '1' ]]; then
        echo '[pve-mac] Using configured headless signing wrapper with Developer ID Application keychain.'
        export CSC_KEYCHAIN=\"\$MAC_SIGNING_KEYCHAIN\"
        unset CSC_IDENTITY_AUTO_DISCOVERY
        \"\$MAC_SIGNING_WRAPPER\" --long -- \"\$(pwd)/../../node_modules/.bin/electron-builder\" --mac \"--\${TARGET_ARCH}\" --publish never \"-c.electronVersion=\${ELECTRON_VERSION}\"
      else
        LOGIN_IDENTITIES=\"\$(security find-identity -v -p codesigning 2>/dev/null || true)\"
        if [[ -z \"\${CSC_LINK:-}\" ]] && { ! grep -q 'Developer ID Application' <<< \"\$LOGIN_IDENTITIES\" || ! security show-keychain-info \"\$HOME/Library/Keychains/login.keychain-db\" >/dev/null 2>&1; }; then
          echo '[pve-mac] Warning: No unlocked Developer ID certificate available in SSH session; building unsigned preview.'
          export CSC_IDENTITY_AUTO_DISCOVERY=false
        fi
        ../../node_modules/.bin/electron-builder --mac \"--\${TARGET_ARCH}\" --publish never \"-c.electronVersion=\${ELECTRON_VERSION}\"
      fi
    )

    APP_DIR=\"apps/desktop/release/mac-\${TARGET_ARCH}\"
    [[ \"\$TARGET_ARCH\" == 'x64' ]] && APP_DIR='apps/desktop/release/mac'
    APP_PATH=\"\${APP_DIR}/Fugue.app\"
    DMG_PATH=\"apps/desktop/release/Fugue-\${PKG_VERSION}-\${TARGET_ARCH}.dmg\"
    ZIP_PATH=\"apps/desktop/release/Fugue-\${PKG_VERSION}-\${TARGET_ARCH}-mac.zip\"

    CODESIGN_INFO=\"\$(codesign -dvv \"\$APP_PATH\" 2>&1 || true)\"
    if [[ \"\$USE_SIGNING_WRAPPER\" == '1' ]]; then
      echo \"[pve-mac] Verifying Developer ID code signature on \$APP_PATH ...\"
      codesign --verify --deep --strict --verbose=2 \"\$APP_PATH\"
      if ! grep -q '^Authority=Developer ID Application:' <<< \"\$CODESIGN_INFO\"; then
        echo \"[pve-mac] Error: \$APP_PATH is missing a Developer ID Application signature; aborting.\" >&2
        exit 1
      fi
    fi

    if [[ \"\$USE_SIGNING_WRAPPER\" == '1' && -n \"\${MAC_NOTARY_KEYCHAIN_PROFILE:-}\" ]]; then
      echo '[pve-mac] Submitting Fugue.app & DMG for Apple notarization & stapling via keychain profile...'
      XCODE_EXEC=\"\${MAC_XCODE_WRAPPER:-/usr/bin/env}\"
      NOTARIZE_ZIP=\"/tmp/Fugue-\${TARGET_ARCH}-notarize.zip\"
      rm -f \"\$NOTARIZE_ZIP\"
      ditto -c -k --keepParent \"\$APP_PATH\" \"\$NOTARIZE_ZIP\"
      \"\$MAC_SIGNING_WRAPPER\" --long -- \"\$XCODE_EXEC\" /usr/bin/xcrun notarytool submit \"\$NOTARIZE_ZIP\" --keychain-profile \"\$MAC_NOTARY_KEYCHAIN_PROFILE\" --keychain \"\$MAC_SIGNING_KEYCHAIN\" --wait
      rm -f \"\$NOTARIZE_ZIP\"
      \"\$XCODE_EXEC\" /usr/bin/xcrun stapler staple \"\$APP_PATH\"
      \"\$XCODE_EXEC\" /usr/bin/xcrun stapler validate \"\$APP_PATH\"

      rm -f \"\$ZIP_PATH\" \"\${ZIP_PATH}.blockmap\"
      ditto -c -k --keepParent \"\$APP_PATH\" \"\$ZIP_PATH\"

      \"\$MAC_SIGNING_WRAPPER\" --long -- \"\$XCODE_EXEC\" /usr/bin/xcrun notarytool submit \"\$DMG_PATH\" --keychain-profile \"\$MAC_NOTARY_KEYCHAIN_PROFILE\" --keychain \"\$MAC_SIGNING_KEYCHAIN\" --wait
      \"\$XCODE_EXEC\" /usr/bin/xcrun stapler staple \"\$DMG_PATH\"
      \"\$XCODE_EXEC\" /usr/bin/xcrun stapler validate \"\$DMG_PATH\"
    elif [[ -n \"\${APPLE_ID:-}\" && -n \"\${APPLE_PASSWORD:-}\" && -n \"\${APPLE_TEAM_ID:-}\" ]] && grep -q '^Authority=Developer ID Application:' <<< \"\$CODESIGN_INFO\"; then
      echo '[pve-mac] Submitting Fugue.app & DMG for Apple notarization & stapling...'
      NOTARIZE_ZIP=\"/tmp/Fugue-\${TARGET_ARCH}-notarize.zip\"
      rm -f \"\$NOTARIZE_ZIP\"
      ditto -c -k --keepParent \"\$APP_PATH\" \"\$NOTARIZE_ZIP\"
      xcrun notarytool submit \"\$NOTARIZE_ZIP\" --apple-id \"\$APPLE_ID\" --password \"\$APPLE_PASSWORD\" --team-id \"\$APPLE_TEAM_ID\" --wait
      rm -f \"\$NOTARIZE_ZIP\"
      xcrun stapler staple \"\$APP_PATH\"
      xcrun stapler validate \"\$APP_PATH\"

      rm -f \"\$ZIP_PATH\" \"\${ZIP_PATH}.blockmap\"
      ditto -c -k --keepParent \"\$APP_PATH\" \"\$ZIP_PATH\"

      xcrun notarytool submit \"\$DMG_PATH\" --apple-id \"\$APPLE_ID\" --password \"\$APPLE_PASSWORD\" --team-id \"\$APPLE_TEAM_ID\" --wait
      xcrun stapler staple \"\$DMG_PATH\"
      xcrun stapler validate \"\$DMG_PATH\"
    fi

    node -e '
      const crypto = require(\"node:crypto\");
      const fs = require(\"node:fs\");
      const path = require(\"node:path\");
      const { createRequire } = require(\"node:module\");
      const ebPkg = require.resolve(\"electron-builder/package.json\", { paths: [process.cwd(), \"apps/desktop\"] });
      const { buildBlockMap } = createRequire(ebPkg)(\"app-builder-lib/out/targets/blockmap/blockmap\");
      const zipPath = process.argv[1];
      const dmgPath = process.argv[2];
      const version = process.argv[3];
      (async () => {
        await buildBlockMap(zipPath, \"gzip\", zipPath + \".blockmap\");
        const hashEntry = (p) => {
          const buf = fs.readFileSync(p);
          const bm = p + \".blockmap\";
          const bmSize = fs.existsSync(bm) ? fs.statSync(bm).size : undefined;
          return { url: path.basename(p), sha512: crypto.createHash(\"sha512\").update(buf).digest(\"base64\"), size: buf.length, ...(bmSize ? { blockMapSize: bmSize } : {}) };
        };
        const entries = [hashEntry(zipPath), hashEntry(dmgPath)];
        const p0 = entries[0];
        const now = new Date().toISOString();
        const yml = [\"version: \" + version, \"files:\", ...entries.flatMap((e) => [\"  - url: \" + e.url, \"    sha512: \" + e.sha512, \"    size: \" + e.size, ...(e.blockMapSize ? [\"    blockMapSize: \" + e.blockMapSize] : [])]), \"path: \" + p0.url, \"sha512: \" + p0.sha512, \"releaseDate: \x27\" + now + \"\x27\", \"\"].join(\"\n\");
        fs.writeFileSync(\"apps/desktop/release/latest-mac.yml\", yml, \"utf8\");
        fs.writeFileSync(\"apps/desktop/release/beta-mac.yml\", yml, \"utf8\");
      })().catch((e) => { console.error(e); process.exit(1); });
    ' \"\$ZIP_PATH\" \"\$DMG_PATH\" \"\$PKG_VERSION\"
  "

  mkdir -p "${STAGE_ROOT}/mac-${target_arch}"
  rm -rf "${STAGE_ROOT}/mac-${target_arch}/"*
  local ver
  ver="$(python3 -c 'import json; print(json.load(open("'"$ROOT_DIR"'/apps/desktop/package.json"))["version"])')"
  for asset in \
    "Fugue-${ver}-${target_arch}.dmg" \
    "Fugue-${ver}-${target_arch}-mac.zip" \
    "Fugue-${ver}-${target_arch}-mac.zip.blockmap" \
    "latest-mac.yml" \
    "beta-mac.yml"; do
    scp -q -o BatchMode=yes "${MAC_BUILD_USER}@${mac_host}:${MAC_BUILD_DIR}/apps/desktop/release/${asset}" "${STAGE_ROOT}/mac-${target_arch}/${asset}"
  done
  echo "[pve-mac] macOS (${target_arch}) artifacts staged cleanly in ${STAGE_ROOT}/mac-${target_arch}:"
  ls -lh "${STAGE_ROOT}/mac-${target_arch}"
}

cmd_publish() {
  local channel="${1:-stable}"
  local ver
  ver="$(python3 -c 'import json; print(json.load(open("'"$ROOT_DIR"'/apps/desktop/package.json"))["version"])')"
  local tag="v${ver}"

  bash "$ROOT_DIR/scripts/check-hygiene.sh"
  bash "$ROOT_DIR/scripts/remote-dev.sh" exec "pnpm install --frozen-lockfile && pnpm build && pnpm typecheck && pnpm test && pnpm evals"

  rm -rf "$STAGE_ROOT"
  mkdir -p "$STAGE_ROOT/upload"

  cmd_build_mac arm64 &
  local pid_mac=$!
  cmd_build_win &
  local pid_win=$!
  wait "$pid_mac"
  wait "$pid_win"
  cmd_build_android

  cp "${STAGE_ROOT}"/mac-arm64/* "$STAGE_ROOT/upload/"
  cp "${STAGE_ROOT}"/win-x64/* "$STAGE_ROOT/upload/"
  cp "${STAGE_ROOT}"/android/* "$STAGE_ROOT/upload/"

  if [[ "$channel" == "beta" ]]; then
    rm -f "$STAGE_ROOT/upload/latest-mac.yml" "$STAGE_ROOT/upload/latest.yml"
  fi

  if ! gh release view "$tag" >/dev/null 2>&1; then
    local flags=()
    [[ "$channel" == "beta" ]] && flags+=("--prerelease")
    gh release create "$tag" --title "Fugue ${tag}" --notes "Fugue ${tag} multi-platform release (macOS, Windows, Android) built via dedicated PVE build fleet." "${flags[@]}"
  fi

  gh release upload "$tag" "$STAGE_ROOT/upload/"* --clobber
  echo "[pve-release] Successfully published ${tag} (${channel}) to GitHub Releases with zero Actions minutes!"
}

ACTION="${1:-status}"
shift || true

case "$ACTION" in
  status)
    cmd_status
    ;;
  build-win)
    cmd_build_win "$@"
    ;;
  build-android)
    cmd_build_android "$@"
    ;;
  build-ios)
    cmd_build_ios "$@"
    ;;
  build-mac)
    cmd_build_mac "$@"
    ;;
  publish)
    cmd_publish "$@"
    ;;
  *)
    echo "Usage: $0 {status|build-mac [arm64|x64]|build-win|build-android|build-ios|publish [stable|beta]}" >&2
    exit 1
    ;;
esac
