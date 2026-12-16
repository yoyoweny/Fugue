import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { app, type BrowserWindow } from 'electron';
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater';
import { resolvePersistentDataDir } from './paths';

export const READ_ONLY_VOLUME_PREFIX = 'READ_ONLY_VOLUME:';

export type ElectronUpdateChannel = 'stable' | 'beta';

const UPDATER_CHANNEL_FILE = 'updater-channel.json';

function normalizeUpdateChannel(raw: unknown): ElectronUpdateChannel {
  return raw === 'beta' ? 'beta' : 'stable';
}

function readPersistedUpdateChannel(): ElectronUpdateChannel {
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

function writePersistedUpdateChannel(channel: ElectronUpdateChannel): void {
  try {
    const filePath = path.join(resolvePersistentDataDir(), UPDATER_CHANNEL_FILE);
    const tmpPath = `${filePath}.tmp`;
    writeFileSync(tmpPath, JSON.stringify({ channel }, null, 2) + '\n', 'utf8');
    renameSync(tmpPath, filePath);
  } catch {
    // Non-fatal: keep in-memory channel active even if disk write fails.
  }
}

export interface ElectronAppUpdateInfo {
  version: string;
  currentVersion: string;
  body?: string;
  date?: string;
}

function isRunningFromReadOnlyMacVolume(): boolean {
  if (process.platform !== 'darwin') {
    return false;
  }
  const execPath = process.execPath || '';
  return execPath.startsWith('/Volumes/') || execPath.includes('/AppTranslocation/');
}

function extractReleaseNotes(notes: UpdateInfo['releaseNotes']): string | undefined {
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

/**
 * Native Electron auto-updater controller backed by `electron-updater` (GitHub Releases).
 * Coordinates cleanly with `WorkbenchStore` explicit check -> download -> restart flow
 * and shuts down the local daemon before triggering `quitAndInstall`.
 */
export class ElectronUpdaterController {
  private mainWindow: BrowserWindow | null = null;
  private readonly beforeInstallShutdown: () => Promise<void>;
  private hasDownloadedUpdate = false;
  private channel: ElectronUpdateChannel = 'stable';

  constructor(beforeInstallShutdown: () => Promise<void>) {
    this.beforeInstallShutdown = beforeInstallShutdown;

    // Store explicitly drives check -> download (with progress bar) -> restart
    // Keep differential `.zip.blockmap` (macOS) & `.exe.blockmap` (Windows NSIS) enabled.
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.disableDifferentialDownload = false;
    this.applyChannel(readPersistedUpdateChannel());

    autoUpdater.on('download-progress', (progress: ProgressInfo) => {
      this.emitProgress(progress.transferred, progress.total);
    });

    autoUpdater.on('update-downloaded', () => {
      this.hasDownloadedUpdate = true;
    });
  }

  private applyChannel(nextChannel: ElectronUpdateChannel): void {
    this.channel = nextChannel;
    autoUpdater.channel = nextChannel === 'beta' ? 'beta' : 'latest';
    autoUpdater.allowPrerelease = nextChannel === 'beta';
  }

  syncPersistedChannel(): ElectronUpdateChannel {
    const persisted = readPersistedUpdateChannel();
    this.applyChannel(persisted);
    return persisted;
  }

  getChannel(): ElectronUpdateChannel {
    return this.channel;
  }

  setChannel(rawChannel: unknown): ElectronUpdateChannel {
    const nextChannel = normalizeUpdateChannel(rawChannel);
    if (nextChannel !== this.channel) {
      this.hasDownloadedUpdate = false;
    }
    this.applyChannel(nextChannel);
    writePersistedUpdateChannel(nextChannel);
    return nextChannel;
  }

  attachWindow(win: BrowserWindow | null): void {
    this.mainWindow = win;
  }

  private emitProgress(downloaded: number, total?: number): void {
    const win = this.mainWindow;
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
      return;
    }
    win.webContents.send('updater:progress', {
      downloaded: Number.isFinite(downloaded) ? Math.max(0, Math.floor(downloaded)) : 0,
      total: typeof total === 'number' && Number.isFinite(total) && total > 0 ? Math.floor(total) : null
    });
  }

  async checkForUpdate(): Promise<ElectronAppUpdateInfo | null> {
    if (!app.isPackaged) {
      return null;
    }

    const checkState: { available: UpdateInfo | null } = { available: null };
    const onAvailable = (info: UpdateInfo) => {
      checkState.available = info;
    };
    const onNotAvailable = () => {
      checkState.available = null;
    };

    autoUpdater.once('update-available', onAvailable);
    autoUpdater.once('update-not-available', onNotAvailable);

    try {
      const result = await autoUpdater.checkForUpdates();
      const resultRecord = result as
        | { isUpdateAvailable?: boolean; updateInfo?: UpdateInfo }
        | null
        | undefined;
      const info =
        checkState.available ??
        (resultRecord?.isUpdateAvailable ? (resultRecord.updateInfo ?? null) : null);
      if (!info || !info.version || info.version === app.getVersion()) {
        return null;
      }

      const body = extractReleaseNotes(info.releaseNotes);
      const date =
        typeof info.releaseDate === 'string' && info.releaseDate.trim().length > 0
          ? info.releaseDate.trim()
          : undefined;

      return {
        version: info.version,
        currentVersion: app.getVersion(),
        ...(body !== undefined ? { body } : {}),
        ...(date !== undefined ? { date } : {})
      };
    } finally {
      autoUpdater.removeListener('update-available', onAvailable);
      autoUpdater.removeListener('update-not-available', onNotAvailable);
    }
  }

  async downloadUpdate(): Promise<void> {
    if (!app.isPackaged) {
      return;
    }
    if (isRunningFromReadOnlyMacVolume()) {
      throw new Error(
        `${READ_ONLY_VOLUME_PREFIX} Move Fugue.app to /Applications before installing in-app updates.`
      );
    }
    this.hasDownloadedUpdate = false;
    await autoUpdater.downloadUpdate();
    this.hasDownloadedUpdate = true;
  }

  async installAndRestart(): Promise<void> {
    if (!app.isPackaged) {
      return;
    }
    if (isRunningFromReadOnlyMacVolume()) {
      throw new Error(
        `${READ_ONLY_VOLUME_PREFIX} Move Fugue.app to /Applications before installing in-app updates.`
      );
    }
    if (!this.hasDownloadedUpdate) {
      await this.downloadUpdate();
    }
    await this.beforeInstallShutdown();
    setImmediate(() => {
      autoUpdater.quitAndInstall(false, true);
    });
  }
}
