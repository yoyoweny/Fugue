import { app, type BrowserWindow } from 'electron';
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater';

export const READ_ONLY_VOLUME_PREFIX = 'READ_ONLY_VOLUME:';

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

  constructor(beforeInstallShutdown: () => Promise<void>) {
    this.beforeInstallShutdown = beforeInstallShutdown;

    // Store explicitly drives check -> download (with progress bar) -> restart
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowPrerelease = false;

    autoUpdater.on('download-progress', (progress: ProgressInfo) => {
      this.emitProgress(progress.transferred, progress.total);
    });

    autoUpdater.on('update-downloaded', () => {
      this.hasDownloadedUpdate = true;
    });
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
