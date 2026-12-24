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
  isPrereleaseSemver,
  MANUAL_INSTALL_REQUIRED_PREFIX,
  normalizeUpdateChannel,
  normalizeUpdaterError,
  READ_ONLY_VOLUME_PREFIX,
  readPersistedUpdateChannel,
  validateDownloadedUpdateCandidate,
  writePersistedUpdateChannel,
  type AutoUpdaterLike,
  type ElectronAppUpdateInfo,
  type ElectronUpdateChannel
} from './updater-helpers';

export {
  buildReleasePageUrl,
  GITHUB_RELEASES_BASE_URL,
  isPrereleaseSemver,
  MANUAL_INSTALL_REQUIRED_PREFIX,
  READ_ONLY_VOLUME_PREFIX,
  type AutoUpdaterLike,
  type ElectronAppUpdateInfo,
  type ElectronUpdateChannel
};

const DEFAULT_DOWNLOAD_CONFIRM_TIMEOUT_MS = 15_000;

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
  onInstallFailedRecovery?: () => Promise<void> | void;
  onAsyncInstallError?: (message: string) => void;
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
  private readonly onInstallFailedRecovery?: () => Promise<void> | void;
  private readonly onAsyncInstallError?: (message: string) => void;
  private hasDownloadedUpdate = false;
  private installingUpdate = false;
  private awaitingSyncInstall = false;
  private syncInstallError: unknown = undefined;
  private installAttemptId = 0;
  private activeRecovery: { attemptId: number; promise: Promise<Error> } | null = null;
  private latestAvailableVersion: string | null = null;
  private channel: ElectronUpdateChannel = 'stable';
  private channelEpoch = 0;
  private activeCheckAttemptId = 0;
  private downloadedChannelEpoch: number | null = null;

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
    this.onInstallFailedRecovery = deps?.onInstallFailedRecovery;
    this.onAsyncInstallError = deps?.onAsyncInstallError;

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

    // Always attach an error listener so EventEmitter never throws uncaught 'error' events,
    // immediately invalidates downloaded readiness, and recovers from async quitAndInstall failures.
    this.updaterRef.on('error', (err: unknown) => {
      this.hasDownloadedUpdate = false;
      this.downloadedChannelEpoch = null;
      if (!this.installingUpdate) return;
      if (this.awaitingSyncInstall) {
        if (this.syncInstallError === undefined) {
          this.syncInstallError = err ?? new Error('Failed to launch installer and restart application.');
        }
        return;
      }
      const attemptId = this.installAttemptId;
      void this.recoverAfterFailedInstall(attemptId, err).then((finalErr) => {
        this.onAsyncInstallError?.(finalErr.message);
      });
    });
  }

  private recoverAfterFailedInstall(attemptId: number, err: unknown): Promise<Error> {
    if (this.activeRecovery?.attemptId === attemptId) return this.activeRecovery.promise;
    const baseErr = normalizeUpdaterError(err, 'Failed to launch installer and restart application.');
    this.installingUpdate = false;
    this.hasDownloadedUpdate = false;
    this.downloadedChannelEpoch = null;
    const promise = (async (): Promise<Error> => {
      if (!this.onInstallFailedRecovery) return baseErr;
      try {
        await Promise.resolve(this.onInstallFailedRecovery());
        return baseErr;
      } catch (recErr) {
        const detail = recErr instanceof Error ? recErr.message : String(recErr);
        return new Error(
          `${baseErr.message} Local daemon recovery also failed (${detail}). Please restart Fugue or retry.`
        );
      }
    })();
    this.activeRecovery = { attemptId, promise };
    return promise;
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
      this.channelEpoch += 1;
      this.hasDownloadedUpdate = false;
      this.downloadedChannelEpoch = null;
      this.latestAvailableVersion = null;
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
    if (!this.appRef.isPackaged) return null;
    const checkAttemptId = ++this.activeCheckAttemptId;
    const startChannelEpoch = this.channelEpoch;
    const isStaleCheck = (): boolean =>
      this.channelEpoch !== startChannelEpoch || this.activeCheckAttemptId !== checkAttemptId;
    const checkState: { available: UpdateInfo | null; error: Error | null } = { available: null, error: null };
    const onAvailable = (info: UpdateInfo) => { if (!isStaleCheck()) checkState.available = info; };
    const onNotAvailable = () => { if (!isStaleCheck()) checkState.available = null; };
    const onError = (err: unknown) => {
      if (!isStaleCheck()) checkState.error = normalizeUpdaterError(err, 'Failed to check for updates.');
    };

    this.updaterRef.on('update-available', onAvailable);
    this.updaterRef.on('update-not-available', onNotAvailable);
    this.updaterRef.on('error', onError);

    try {
      const result = await this.updaterRef.checkForUpdates();
      if (isStaleCheck()) return null;

      const resultRecord = result as { isUpdateAvailable?: boolean; updateInfo?: UpdateInfo } | null | undefined;
      const hasAuthoritativeResult = typeof resultRecord?.isUpdateAvailable === 'boolean';
      if (!hasAuthoritativeResult && checkState.error) throw checkState.error;
      const eventInfo = checkState.available;
      const recordInfo = resultRecord?.updateInfo ?? null;
      const info = hasAuthoritativeResult
        ? resultRecord.isUpdateAvailable
          ? recordInfo
            ? eventInfo && eventInfo.version === recordInfo.version
              ? { ...eventInfo, ...recordInfo }
              : recordInfo
            : eventInfo
          : null
        : eventInfo;

      const currentVersion = this.appRef.getVersion().trim();
      const candidateVersion = typeof info?.version === 'string' ? info.version.trim() : '';
      const isPrereleaseOnStable = this.channel === 'stable' && isPrereleaseSemver(candidateVersion);
      if (!info || !candidateVersion || isPrereleaseOnStable || !isNewerSemver(candidateVersion, currentVersion)) {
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

    const startChannelEpoch = this.channelEpoch;
    const expectedChannel = this.channel;
    const expectedVersion = this.latestAvailableVersion;
    this.hasDownloadedUpdate = false;
    this.downloadedChannelEpoch = null;

    let downloadedConfirmed = false;
    let updaterError: Error | null = null;
    let resolveDownloaded: (() => void) | null = null;
    let rejectDownloaded: ((err: Error) => void) | null = null;

    const downloadedEventPromise = new Promise<void>((resolve, reject) => {
      resolveDownloaded = resolve;
      rejectDownloaded = reject;
    });
    downloadedEventPromise.catch(() => undefined);

    const clearIfCurrentEpoch = () => {
      if (this.channelEpoch === startChannelEpoch) { this.hasDownloadedUpdate = false; this.downloadedChannelEpoch = null; }
    };
    const onDownloaded = (info?: UpdateInfo) => {
      const downloadedVersion = typeof info?.version === 'string' ? info.version.trim() : '';
      const currentVersion = this.appRef.getVersion().trim();
      const validationErr = validateDownloadedUpdateCandidate({
        startChannelEpoch,
        currentChannelEpoch: this.channelEpoch,
        expectedChannel,
        currentChannel: this.channel,
        expectedVersion,
        downloadedVersion,
        currentVersion
      });
      if (validationErr) {
        updaterError = validationErr;
        clearIfCurrentEpoch();
        rejectDownloaded?.(validationErr);
        return;
      }
      downloadedConfirmed = true;
      this.hasDownloadedUpdate = true;
      this.downloadedChannelEpoch = startChannelEpoch;
      resolveDownloaded?.();
    };

    const onError = (err: unknown) => {
      const normalized = normalizeUpdaterError(err, 'Failed to download or verify update package.');
      updaterError = normalized;
      clearIfCurrentEpoch();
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
      if (
        !downloadedConfirmed ||
        !this.hasDownloadedUpdate ||
        this.channelEpoch !== startChannelEpoch
      ) {
        clearIfCurrentEpoch();
        throw (
          updaterError ??
          new Error('Update package did not complete verification; refusing to mark ready.')
        );
      }
    } catch (err) {
      clearIfCurrentEpoch();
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
    if (this.installingUpdate) {
      return;
    }
    if (!this.hasDownloadedUpdate || this.downloadedChannelEpoch !== this.channelEpoch) {
      await this.downloadUpdate();
    }
    if (!this.hasDownloadedUpdate || this.downloadedChannelEpoch !== this.channelEpoch) {
      throw new Error('No verified update package is ready to install.');
    }
    const attemptId = ++this.installAttemptId;
    this.installingUpdate = true;
    this.awaitingSyncInstall = true;
    this.syncInstallError = undefined;
    try {
      await this.beforeInstallShutdown();
      if (this.syncInstallError !== undefined) throw this.syncInstallError;
      await new Promise<void>((resolve, reject) => {
        setImmediate(() => {
          try {
            this.updaterRef.quitAndInstall(false, true);
            if (this.syncInstallError !== undefined) {
              reject(this.syncInstallError);
              return;
            }
            resolve();
          } catch (err) {
            reject(this.syncInstallError ?? err);
          }
        });
      });
      if (this.syncInstallError !== undefined) throw this.syncInstallError;
    } catch (err) {
      throw await this.recoverAfterFailedInstall(attemptId, err);
    } finally {
      this.awaitingSyncInstall = false;
      this.syncInstallError = undefined;
    }
  }
}
