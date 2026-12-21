import { app, shell, type BrowserWindow } from 'electron';
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater';
import { isNewerSemver } from '../src/services/updater/semver';
import { hasDeveloperIdMacSignature } from './mac-codesign';
import { validateExternalHttpUrl } from './paths';
import {
  buildReleasePageUrl,
  defaultIsRunningFromReadOnlyMacVolume,
  extractReleaseNotes,
  GITHUB_RELEASES_BASE_URL,
  MANUAL_INSTALL_REQUIRED_PREFIX,
  normalizeUpdateChannel,
  normalizeUpdaterError,
  READ_ONLY_VOLUME_PREFIX,
  readPersistedUpdateChannel,
  writePersistedUpdateChannel,
  type ElectronUpdateChannel
} from './updater-helpers';

export {
  buildReleasePageUrl,
  GITHUB_RELEASES_BASE_URL,
  MANUAL_INSTALL_REQUIRED_PREFIX,
  READ_ONLY_VOLUME_PREFIX,
  type ElectronUpdateChannel
};

const DEFAULT_DOWNLOAD_CONFIRM_TIMEOUT_MS = 15_000;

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

export interface ElectronUpdaterDeps {
  app?: { isPackaged: boolean; getVersion(): string };
  autoUpdater?: AutoUpdaterLike;
  openExternal?: (url: string) => Promise<void>;
  platform?: NodeJS.Platform;
  isReadOnlyMacVolume?: () => boolean;
  isMacDeveloperIdSigned?: () => boolean;
  readPersistedChannel?: () => ElectronUpdateChannel;
  writePersistedChannel?: (channel: ElectronUpdateChannel) => void;
  downloadConfirmTimeoutMs?: number;
}

/**
 * Native Electron auto-updater controller backed by `electron-updater` (GitHub Releases).
 * Enforces strict SemVer upgrade-only gating (`latest > current`), genuine `'update-downloaded'`
 * confirmation (never faking ready state), safe unsigned-macOS manual-download fallback without
 * killing the local daemon, and graceful daemon shutdown before `quitAndInstall`.
 */
export class ElectronUpdaterController {
  private mainWindow: BrowserWindow | null = null;
  private readonly beforeInstallShutdown: () => Promise<void>;
  private readonly appRef: { isPackaged: boolean; getVersion(): string };
  private readonly updaterRef: AutoUpdaterLike;
  private readonly openExternalRef: (url: string) => Promise<void>;
  private readonly platform: NodeJS.Platform;
  private readonly isReadOnlyMacVolumeRef: () => boolean;
  private readonly isMacDeveloperIdSignedRef: () => boolean;
  private readonly readPersistedChannelRef: () => ElectronUpdateChannel;
  private readonly writePersistedChannelRef: (channel: ElectronUpdateChannel) => void;
  private readonly downloadConfirmTimeoutMs: number;
  private hasDownloadedUpdate = false;
  private latestAvailableVersion: string | null = null;
  private channel: ElectronUpdateChannel = 'stable';

  constructor(beforeInstallShutdown: () => Promise<void>, deps?: ElectronUpdaterDeps) {
    this.beforeInstallShutdown = beforeInstallShutdown;
    this.appRef = deps?.app ?? app;
    this.updaterRef = deps?.autoUpdater ?? autoUpdater;
    this.openExternalRef = deps?.openExternal ?? ((url) => shell.openExternal(url));
    this.platform = deps?.platform ?? process.platform;
    this.isReadOnlyMacVolumeRef = deps?.isReadOnlyMacVolume ?? defaultIsRunningFromReadOnlyMacVolume;
    this.isMacDeveloperIdSignedRef =
      deps?.isMacDeveloperIdSigned ?? (() => hasDeveloperIdMacSignature());
    this.readPersistedChannelRef = deps?.readPersistedChannel ?? readPersistedUpdateChannel;
    this.writePersistedChannelRef = deps?.writePersistedChannel ?? writePersistedUpdateChannel;
    this.downloadConfirmTimeoutMs =
      deps?.downloadConfirmTimeoutMs ?? DEFAULT_DOWNLOAD_CONFIRM_TIMEOUT_MS;

    // Store explicitly drives check -> download (with progress bar) -> restart
    // Keep differential `.zip.blockmap` (macOS) & `.exe.blockmap` (Windows NSIS) enabled.
    this.updaterRef.autoDownload = false;
    this.updaterRef.autoInstallOnAppQuit = false;
    this.updaterRef.allowDowngrade = false;
    this.updaterRef.disableDifferentialDownload = false;
    this.applyChannel(this.readPersistedChannelRef());

    this.updaterRef.on('download-progress', (progress: ProgressInfo) => {
      this.emitProgress(progress.transferred, progress.total);
    });

    // Always attach an error listener so EventEmitter never throws uncaught 'error' events
    // and any native updater failure immediately invalidates downloaded readiness.
    this.updaterRef.on('error', () => {
      this.hasDownloadedUpdate = false;
    });
  }

  private isUnsignedMacPreviewBuild(): boolean {
    return this.platform === 'darwin' && !this.isMacDeveloperIdSignedRef();
  }

  private async openReleasePageBestEffort(version?: string | null): Promise<string> {
    const releaseUrl = buildReleasePageUrl(version ?? this.latestAvailableVersion);
    try {
      const safeUrl = validateExternalHttpUrl(releaseUrl);
      await this.openExternalRef(safeUrl);
    } catch {
      // Non-fatal: still surface clear manual-download guidance with the release URL.
    }
    return releaseUrl;
  }

  private applyChannel(nextChannel: ElectronUpdateChannel): void {
    this.channel = nextChannel;
    this.updaterRef.channel = nextChannel === 'beta' ? 'beta' : 'latest';
    this.updaterRef.allowPrerelease = nextChannel === 'beta';
  }

  syncPersistedChannel(): ElectronUpdateChannel {
    const persisted = this.readPersistedChannelRef();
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
    this.writePersistedChannelRef(nextChannel);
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
    if (!this.appRef.isPackaged) {
      return null;
    }

    const checkState: { available: UpdateInfo | null; error: Error | null } = {
      available: null,
      error: null
    };
    const onAvailable = (info: UpdateInfo) => {
      checkState.available = info;
    };
    const onNotAvailable = () => {
      checkState.available = null;
    };
    const onError = (err: unknown) => {
      checkState.error = normalizeUpdaterError(err, 'Failed to check for updates.');
    };

    this.updaterRef.once('update-available', onAvailable);
    this.updaterRef.once('update-not-available', onNotAvailable);
    this.updaterRef.once('error', onError);

    try {
      const result = await this.updaterRef.checkForUpdates();
      if (checkState.error) {
        throw checkState.error;
      }

      const resultRecord = result as
        | { isUpdateAvailable?: boolean; updateInfo?: UpdateInfo }
        | null
        | undefined;
      const info =
        checkState.available ??
        (resultRecord?.isUpdateAvailable ? (resultRecord.updateInfo ?? null) : null);

      const currentVersion = this.appRef.getVersion().trim();
      const candidateVersion = typeof info?.version === 'string' ? info.version.trim() : '';
      if (!info || !candidateVersion || !isNewerSemver(candidateVersion, currentVersion)) {
        this.hasDownloadedUpdate = false;
        this.latestAvailableVersion = null;
        return null;
      }

      this.latestAvailableVersion = candidateVersion;
      const body = extractReleaseNotes(info.releaseNotes);
      const date =
        typeof info.releaseDate === 'string' && info.releaseDate.trim().length > 0
          ? info.releaseDate.trim()
          : undefined;
      const manualInstallRequired = this.isUnsignedMacPreviewBuild();
      const releaseUrl = buildReleasePageUrl(candidateVersion);

      return {
        version: candidateVersion,
        currentVersion,
        ...(body !== undefined ? { body } : {}),
        ...(date !== undefined ? { date } : {}),
        ...(manualInstallRequired ? { manualInstallRequired: true, releaseUrl } : {})
      };
    } finally {
      this.updaterRef.removeListener('update-available', onAvailable);
      this.updaterRef.removeListener('update-not-available', onNotAvailable);
      this.updaterRef.removeListener('error', onError);
    }
  }

  async downloadUpdate(): Promise<void> {
    if (!this.appRef.isPackaged) {
      return;
    }
    if (this.isReadOnlyMacVolumeRef()) {
      throw new Error(
        `${READ_ONLY_VOLUME_PREFIX} Move Fugue.app to /Applications before installing in-app updates.`
      );
    }
    if (this.isUnsignedMacPreviewBuild()) {
      this.hasDownloadedUpdate = false;
      const releaseUrl = await this.openReleasePageBestEffort();
      throw new Error(
        `${MANUAL_INSTALL_REQUIRED_PREFIX} This unsigned macOS preview build cannot install updates in-app. Download the latest DMG from GitHub Releases (${releaseUrl}) and drag Fugue.app into /Applications.`
      );
    }

    this.hasDownloadedUpdate = false;

    let downloadedConfirmed = false;
    let updaterError: Error | null = null;
    let resolveDownloaded: (() => void) | null = null;
    let rejectDownloaded: ((err: Error) => void) | null = null;

    const downloadedEventPromise = new Promise<void>((resolve, reject) => {
      resolveDownloaded = resolve;
      rejectDownloaded = reject;
    });
    downloadedEventPromise.catch(() => undefined);

    const onDownloaded = (info?: UpdateInfo) => {
      const downloadedVersion = typeof info?.version === 'string' ? info.version.trim() : '';
      const currentVersion = this.appRef.getVersion().trim();
      if (downloadedVersion && currentVersion && !isNewerSemver(downloadedVersion, currentVersion)) {
        const err = new Error(
          `Refusing to install non-newer update v${downloadedVersion} over v${currentVersion}.`
        );
        updaterError = err;
        this.hasDownloadedUpdate = false;
        rejectDownloaded?.(err);
        return;
      }
      downloadedConfirmed = true;
      this.hasDownloadedUpdate = true;
      resolveDownloaded?.();
    };

    const onError = (err: unknown) => {
      const normalized = normalizeUpdaterError(err, 'Failed to download or verify update package.');
      updaterError = normalized;
      this.hasDownloadedUpdate = false;
      rejectDownloaded?.(normalized);
    };

    this.updaterRef.once('update-downloaded', onDownloaded);
    this.updaterRef.once('error', onError);

    let confirmTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await this.updaterRef.downloadUpdate();
      if (updaterError) {
        throw updaterError;
      }
      if (!downloadedConfirmed) {
        await Promise.race([
          downloadedEventPromise,
          new Promise<never>((_resolve, reject) => {
            confirmTimer = setTimeout(() => {
              reject(
                new Error(
                  'Update package did not complete native signature verification (update-downloaded event was not received).'
                )
              );
            }, this.downloadConfirmTimeoutMs);
            (confirmTimer as { unref?: () => void }).unref?.();
          })
        ]);
      }
      if (!downloadedConfirmed || !this.hasDownloadedUpdate) {
        throw (
          updaterError ??
          new Error('Update package did not complete verification; refusing to mark ready.')
        );
      }
    } catch (err) {
      this.hasDownloadedUpdate = false;
      throw err;
    } finally {
      if (confirmTimer !== undefined) {
        clearTimeout(confirmTimer);
      }
      this.updaterRef.removeListener('update-downloaded', onDownloaded);
      this.updaterRef.removeListener('error', onError);
    }
  }

  async installAndRestart(): Promise<void> {
    if (!this.appRef.isPackaged) {
      return;
    }
    if (this.isReadOnlyMacVolumeRef()) {
      throw new Error(
        `${READ_ONLY_VOLUME_PREFIX} Move Fugue.app to /Applications before installing in-app updates.`
      );
    }
    if (this.isUnsignedMacPreviewBuild()) {
      this.hasDownloadedUpdate = false;
      const releaseUrl = await this.openReleasePageBestEffort();
      throw new Error(
        `${MANUAL_INSTALL_REQUIRED_PREFIX} This unsigned macOS preview build cannot restart-install updates in-app. Download the latest DMG from GitHub Releases (${releaseUrl}) and drag Fugue.app into /Applications.`
      );
    }
    if (!this.hasDownloadedUpdate) {
      await this.downloadUpdate();
    }
    if (!this.hasDownloadedUpdate) {
      throw new Error('No verified update package is ready to install.');
    }
    await this.beforeInstallShutdown();
    setImmediate(() => {
      this.updaterRef.quitAndInstall(false, true);
    });
  }
}
