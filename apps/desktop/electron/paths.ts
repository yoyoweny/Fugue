import { existsSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { app } from 'electron';

export const APP_BUNDLE_IDENTIFIER = 'dev.fugue.workbench';
export const APP_DISPLAY_NAME = 'Fugue';
export const FUGUE_APP_SCHEME = 'fugue';
export const FUGUE_APP_HOST = 'app';
export const FUGUE_APP_ORIGIN = `${FUGUE_APP_SCHEME}://${FUGUE_APP_HOST}`;

export interface ElectronAppIdentityLike {
  getPath(name: 'appData' | 'userData'): string;
  setName(name: string): void;
  setPath(name: 'userData', value: string): void;
}

/**
 * Normalizes Electron's runtime app name to `'Fugue'` (preventing internal workspace package
 * name `@fugue/desktop` from leaking into macOS menus or OS prompts) while preserving the
 * existing Chromium `userData` profile directory (`@fugue/desktop`) for upgrading users so
 * localStorage, preferences, and embedded browser cookies are never lost.
 *
 * Note: persistent daemon data (`resolvePersistentDataDir()`) lives under
 * `<appData>/dev.fugue.workbench` and is completely independent of `app.getName()`.
 */
export function configureStableAppIdentity(appLike: ElectronAppIdentityLike = app): string {
  const appDataDir = appLike.getPath('appData');
  const legacyUserDataDir = path.join(appDataDir, '@fugue', 'desktop');
  const canonicalUserDataDir = path.join(appDataDir, APP_DISPLAY_NAME);

  appLike.setName(APP_DISPLAY_NAME);

  if (existsSync(legacyUserDataDir) && !existsSync(canonicalUserDataDir)) {
    appLike.setPath('userData', legacyUserDataDir);
    return legacyUserDataDir;
  }

  appLike.setPath('userData', canonicalUserDataDir);
  return canonicalUserDataDir;
}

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

/**
 * Enriches PATH on Windows so desktop daemon tools, ACP CLIs (`claude`, `codex`, `gemini`, `dsh`,
 * `opencode`), Git, Node.js, Scoop, Winget, Cargo, Volta, and npm/pnpm global shims resolve reliably.
 */
export function buildEnrichedWindowsPath(extraDirs: readonly string[] = []): string {
  if (process.platform !== 'win32') {
    return process.env.PATH ?? '';
  }

  const dirs: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (dir: string) => {
    const clean = dir.trim().replace(/[\\/]+$/, '');
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      dirs.push(clean);
    }
  };

  for (const dir of extraDirs) {
    if (isExistingDir(dir)) {
      pushUnique(dir);
    }
  }

  const programFiles = process.env.ProgramFiles?.trim() || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)']?.trim() || 'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA?.trim() || '';
  const appData = process.env.APPDATA?.trim() || '';
  const userProfile = process.env.USERPROFILE?.trim() || homedir() || '';

  const candidates: string[] = [
    path.join(programFiles, 'nodejs'),
    path.join(programFilesX86, 'nodejs'),
    path.join(programFiles, 'Git', 'cmd'),
    path.join(programFiles, 'Git', 'usr', 'bin')
  ];

  if (appData) {
    candidates.push(path.join(appData, 'npm'));
  }
  if (localAppData) {
    candidates.push(
      path.join(localAppData, 'pnpm'),
      path.join(localAppData, 'Programs'),
      path.join(localAppData, 'Programs', 'Git', 'cmd'),
      path.join(localAppData, 'Programs', 'Microsoft VS Code', 'bin'),
      path.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
      path.join(localAppData, 'Volta', 'bin'),
      path.join(localAppData, 'fnm_multishells')
    );
  }
  if (userProfile) {
    candidates.push(
      path.join(userProfile, 'scoop', 'shims'),
      path.join(userProfile, '.cargo', 'bin'),
      path.join(userProfile, '.local', 'bin'),
      path.join(userProfile, '.claude', 'local'),
      path.join(userProfile, '.codex', 'bin'),
      path.join(userProfile, '.npm-global')
    );
  }

  for (const dir of candidates) {
    if (isExistingDir(dir)) {
      pushUnique(dir);
    }
  }

  for (const seg of (process.env.PATH ?? process.env.Path ?? '').split(';')) {
    pushUnique(seg);
  }

  return dirs.join(';');
}

export function buildEnrichedHostPath(extraDirs: readonly string[] = []): string {
  return process.platform === 'win32'
    ? buildEnrichedWindowsPath(extraDirs)
    : buildEnrichedUnixPath(extraDirs);
}

export function isAllowedAppNavigation(
  navUrl: string,
  options: { isPackaged: boolean; devUrl?: string }
): boolean {
  const allowedTarget =
    !options.isPackaged && options.devUrl?.trim() ? options.devUrl.trim() : FUGUE_APP_ORIGIN;
  try {
    const candidate = new URL(navUrl);
    const allowed = new URL(allowedTarget);
    if (allowed.origin !== 'null' && candidate.origin !== 'null') {
      return candidate.origin === allowed.origin;
    }
    return candidate.protocol === allowed.protocol && candidate.host === allowed.host;
  } catch {
    return false;
  }
}
