import { existsSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { app } from 'electron';

export const APP_BUNDLE_IDENTIFIER = 'dev.fugue.workbench';
export const FUGUE_APP_SCHEME = 'fugue';
export const FUGUE_APP_HOST = 'app';
export const FUGUE_APP_ORIGIN = `${FUGUE_APP_SCHEME}://${FUGUE_APP_HOST}`;

/**
 * Resolves the persistent Fugue application data directory, preserving exact path parity
 * with Tauri 2 (`dev.fugue.workbench`) so v0.3.x -> v0.4.0 upgrades keep 100% of user data.
 */
export function resolvePersistentDataDir(): string {
  const override = process.env.FUGUE_DATA_DIR?.trim();
  if (override) {
    const resolved = path.resolve(override);
    mkdirSync(resolved, { recursive: true });
    return resolved;
  }

  let dataDir: string;
  if (process.platform === 'linux') {
    const xdgDataHome =
      process.env.XDG_DATA_HOME?.trim() || path.join(homedir(), '.local', 'share');
    dataDir = path.join(xdgDataHome, APP_BUNDLE_IDENTIFIER);
  } else {
    // macOS: ~/Library/Application Support/dev.fugue.workbench
    // Windows: %APPDATA%\dev.fugue.workbench
    dataDir = path.join(app.getPath('appData'), APP_BUNDLE_IDENTIFIER);
  }

  mkdirSync(dataDir, { recursive: true });
  return dataDir;
}

/**
 * Strictly validates an external `http://` or `https://` URL with a non-empty hostname
 * and zero control/whitespace characters.
 */
export function validateExternalHttpUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('External URL must not be empty.');
  }
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    throw new Error('External URL contains invalid whitespace or control characters.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid external URL: ${trimmed}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Blocked external URL scheme "${parsed.protocol}": only http:// and https:// URLs are permitted.`
    );
  }
  if (!parsed.hostname) {
    throw new Error('External URL is missing a hostname.');
  }
  return parsed.toString();
}

function isExistingDir(dirPath: string): boolean {
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Enriches PATH for Finder-launched macOS / desktop Linux apps so shell tools, git,
 * Homebrew, nvm, fnm, mise, volta, and cargo are reachable in daemon tools and PTY terminals.
 */
export function buildEnrichedUnixPath(extraDirs: readonly string[] = []): string {
  if (process.platform === 'win32') {
    return process.env.PATH ?? '';
  }

  const dirs: string[] = [];
  const pushUnique = (dir: string) => {
    const clean = dir.trim();
    if (clean && !dirs.includes(clean)) {
      dirs.push(clean);
    }
  };

  for (const dir of extraDirs) {
    if (isExistingDir(dir)) {
      pushUnique(dir);
    }
  }

  for (const common of ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/opt/local/bin']) {
    if (isExistingDir(common)) {
      pushUnique(common);
    }
  }

  const home = homedir();
  if (home) {
    const userBins = [
      path.join(home, '.local', 'bin'),
      path.join(home, '.local', 'share', 'mise', 'shims'),
      path.join(home, '.volta', 'bin'),
      path.join(home, '.asdf', 'shims'),
      path.join(home, '.cargo', 'bin'),
      path.join(home, '.npm-global', 'bin'),
      path.join(home, 'bin')
    ];
    for (const dir of userBins) {
      if (isExistingDir(dir)) {
        pushUnique(dir);
      }
    }
  }

  for (const seg of (process.env.PATH ?? '').split(':')) {
    pushUnique(seg);
  }

  for (const sysDir of ['/usr/bin', '/bin', '/usr/sbin', '/sbin']) {
    if (isExistingDir(sysDir)) {
      pushUnique(sysDir);
    }
  }

  return dirs.join(':');
}
