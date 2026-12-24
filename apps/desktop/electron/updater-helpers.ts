import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { UpdateInfo } from 'electron-updater';
import { isNewerSemver, parseSemver } from '../src/services/updater/semver';
import { resolvePersistentDataDir } from './paths';

export const READ_ONLY_VOLUME_PREFIX = 'READ_ONLY_VOLUME:';
export const MANUAL_INSTALL_REQUIRED_PREFIX = 'MANUAL_INSTALL_REQUIRED:';
export const GITHUB_RELEASES_BASE_URL = 'https://github.com/yoyoweny/Fugue/releases';

const UPDATER_CHANNEL_FILE = 'updater-channel.json';

export type ElectronUpdateChannel = 'stable' | 'beta';

export interface ElectronAppUpdateInfo {
  version: string;
  currentVersion: string;
  body?: string;
  date?: string;
  manualInstallRequired?: boolean;
  releaseUrl?: string;
}

export interface AutoUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowDowngrade: boolean;
  disableDifferentialDownload: boolean;
  channel: string | null;
  allowPrerelease: boolean;
  on(event: string, listener: (...args: any[]) => void): unknown;
  once(event: string, listener: (...args: any[]) => void): unknown;
  removeListener(event: string, listener: (...args: any[]) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

export function normalizeUpdateChannel(raw: unknown): ElectronUpdateChannel {
  return raw === 'beta' ? 'beta' : 'stable';
}

export function readPersistedUpdateChannel(): ElectronUpdateChannel {
  try {
    const filePath = path.join(resolvePersistentDataDir(), UPDATER_CHANNEL_FILE);
    if (!existsSync(filePath)) {
      return 'stable';
    }
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { channel?: unknown };
    return normalizeUpdateChannel(parsed?.channel);
  } catch {
    return 'stable';
  }
}

export function writePersistedUpdateChannel(channel: ElectronUpdateChannel): void {
  try {
    const filePath = path.join(resolvePersistentDataDir(), UPDATER_CHANNEL_FILE);
    const tmpPath = `${filePath}.tmp`;
    writeFileSync(tmpPath, JSON.stringify({ channel }, null, 2) + '\n', 'utf8');
    renameSync(tmpPath, filePath);
  } catch {
    // Non-fatal: keep in-memory channel active even if disk write fails.
  }
}

export function defaultIsRunningFromReadOnlyMacVolume(): boolean {
  if (process.platform !== 'darwin') {
    return false;
  }
  const execPath = process.execPath || '';
  return execPath.startsWith('/Volumes/') || execPath.includes('/AppTranslocation/');
}

export function extractReleaseNotes(notes: UpdateInfo['releaseNotes']): string | undefined {
  if (typeof notes === 'string') {
    const trimmed = notes.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(notes)) {
    const parts = notes
      .map((entry) => (entry && typeof entry.note === 'string' ? entry.note.trim() : ''))
      .filter((text) => text.length > 0);
    return parts.length > 0 ? parts.join('\n\n') : undefined;
  }
  return undefined;
}

export function isPrereleaseSemver(version: string): boolean {
  const parsed = parseSemver(version);
  return parsed ? parsed.prerelease.length > 0 : version.includes('-');
}

export function buildReleasePageUrl(version?: string | null): string {
  const clean = typeof version === 'string' ? version.trim().replace(/^v/i, '') : '';
  if (clean && parseSemver(clean)) {
    return `${GITHUB_RELEASES_BASE_URL}/tag/v${encodeURIComponent(clean)}`;
  }
  return `${GITHUB_RELEASES_BASE_URL}/latest`;
}

export function normalizeUpdaterError(err: unknown, fallbackMessage: string): Error {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err;
  }
  const raw = typeof err === 'string' ? err.trim() : String(err ?? '').trim();
  return new Error(raw.length > 0 ? raw : fallbackMessage);
}

export function validateDownloadedUpdateCandidate(params: {
  startChannelEpoch: number;
  currentChannelEpoch: number;
  expectedChannel: ElectronUpdateChannel;
  currentChannel: ElectronUpdateChannel;
  expectedVersion: string | null;
  downloadedVersion: string;
  currentVersion: string;
}): Error | null {
  if (
    params.currentChannelEpoch !== params.startChannelEpoch ||
    params.currentChannel !== params.expectedChannel
  ) {
    return new Error('Update channel changed while downloading; discarding stale package.');
  }
  if (params.expectedChannel === 'stable' && isPrereleaseSemver(params.downloadedVersion)) {
    return new Error(
      `Refusing to install prerelease v${params.downloadedVersion} on stable channel.`
    );
  }
  if (
    params.expectedVersion &&
    params.downloadedVersion &&
    params.downloadedVersion !== params.expectedVersion
  ) {
    return new Error(
      `Downloaded update v${params.downloadedVersion} does not match expected v${params.expectedVersion}.`
    );
  }
  if (
    params.downloadedVersion &&
    params.currentVersion &&
    !isNewerSemver(params.downloadedVersion, params.currentVersion)
  ) {
    return new Error(
      `Refusing to install non-newer update v${params.downloadedVersion} over v${params.currentVersion}.`
    );
  }
  return null;
}
