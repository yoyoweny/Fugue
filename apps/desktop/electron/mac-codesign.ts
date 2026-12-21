import { spawnSync } from 'node:child_process';
import { app } from 'electron';

const DEVELOPER_ID_AUTHORITY_RE = /^Authority=Developer ID Application:/m;
const MAC_APP_CONTENTS_MARKER = '.app/Contents/MacOS/';

let cachedProdDeveloperIdSigned: boolean | null = null;

export interface MacCodesignCheckOptions {
  platform?: NodeJS.Platform;
  isPackaged?: boolean;
  execPath?: string;
  runCodesign?: (bundlePath: string) => { status: number | null; output: string };
}

export interface MacAppCommandLineLike {
  isPackaged: boolean;
  commandLine: {
    appendSwitch(switchName: string): void;
  };
}

/**
 * Extracts the enclosing `.app` bundle path from a macOS executable path
 * (e.g. `/Applications/Fugue.app/Contents/MacOS/Fugue` -> `/Applications/Fugue.app`).
 */
export function resolveMacAppBundlePath(execPath: string = process.execPath): string | null {
  const clean = (execPath || '').trim();
  if (!clean) {
    return null;
  }
  const idx = clean.indexOf(MAC_APP_CONTENTS_MARKER);
  if (idx === -1) {
    return null;
  }
  return clean.slice(0, idx + 4);
}

/**
 * Returns true when `codesign -dv --verbose=2` output confirms a real Apple Developer ID
 * Application signature (required by Squirrel.Mac for verified in-app updates).
 */
export function isDeveloperIdSignatureOutput(output: string): boolean {
  return DEVELOPER_ID_AUTHORITY_RE.test(output);
}

function defaultRunCodesign(bundlePath: string): { status: number | null; output: string } {
  try {
    const res = spawnSync('codesign', ['-dv', '--verbose=2', bundlePath], {
      encoding: 'utf8',
      timeout: 3_000,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
    return { status: res.status, output: combined };
  } catch {
    return { status: null, output: '' };
  }
}

/**
 * Detects whether the running packaged macOS `.app` bundle carries a real
 * `Developer ID Application` code signature.
 * Ad-hoc (`Signature=adhoc`) or unsigned preview builds return `false`.
 */
export function hasDeveloperIdMacSignature(options?: MacCodesignCheckOptions): boolean {
  const usesDefaults = options === undefined;
  if (usesDefaults && cachedProdDeveloperIdSigned !== null) {
    return cachedProdDeveloperIdSigned;
  }

  const platform = options?.platform ?? process.platform;
  const isPackaged = options?.isPackaged ?? app.isPackaged;
  const execPath = options?.execPath ?? process.execPath;

  let signed = false;
  if (platform === 'darwin' && isPackaged) {
    const bundlePath = resolveMacAppBundlePath(execPath);
    if (bundlePath) {
      const run = options?.runCodesign ?? defaultRunCodesign;
      const result = run(bundlePath);
      signed = result.status === 0 && isDeveloperIdSignatureOutput(result.output);
    }
  }

  if (usesDefaults) {
    cachedProdDeveloperIdSigned = signed;
  }
  return signed;
}

/**
 * Prevents Chromium's built-in cookie store (`OSCrypt`) from invoking macOS Keychain
 * (`SecurityAgent` password prompts) on unpackaged or unsigned macOS preview builds.
 * Must be called before `app.whenReady()`.
 */
export function configureMacMockKeychainIfUnsigned(
  appLike: MacAppCommandLineLike = app,
  options?: MacCodesignCheckOptions
): boolean {
  const platform = options?.platform ?? process.platform;
  if (platform !== 'darwin') {
    return false;
  }
  const isSigned = hasDeveloperIdMacSignature(
    options ?? { platform, isPackaged: appLike.isPackaged, execPath: process.execPath }
  );
  if (!isSigned) {
    appLike.commandLine.appendSwitch('use-mock-keychain');
    return true;
  }
  return false;
}
