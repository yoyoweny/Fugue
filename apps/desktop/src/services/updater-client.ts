import {
  getDesktopBridge,
  hasLegacyTestIpcBridge,
  invokeLegacyTestIpc,
  isDesktopShell,
  pickKbFile,
  type DesktopBridgeTestOptions,
  type DesktopUpdateChannel
} from './desktop-bridge';

export type AppUpdateChannel = DesktopUpdateChannel;

export const UPDATER_PROGRESS_EVENT = 'updater://progress';
export const NATIVE_MENU_ACTION_EVENT = 'menu://action';
export const READ_ONLY_VOLUME_PREFIX = 'READ_ONLY_VOLUME:';

export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'up-to-date'
  | 'error';

export type AppUpdateCheckSource = 'menu' | 'settings' | 'auto';

export interface AppUpdateProgress {
  downloaded: number;
  total?: number;
  percent?: number;
}

export interface AppUpdateInfo {
  version: string;
  currentVersion: string;
  body?: string;
  date?: string;
}

export interface AppUpdateState {
  supported: boolean;
  currentVersion: string;
  status: AppUpdateStatus;
  channel?: AppUpdateChannel;
  checkSource?: AppUpdateCheckSource;
  latestVersion?: string;
  releaseNotes?: string;
  pubDate?: string;
  downloadProgress?: AppUpdateProgress;
  autoDownload: boolean;
  error?: string;
  isReadOnlyVolume?: boolean;
  lastCheckedAt?: number;
}

export interface UpdaterProgressPayload {
  downloaded: number;
  total?: number | null;
}

export type UpdaterProgressListener = (progress: AppUpdateProgress) => void;

export interface UpdaterClient {
  readonly supported: boolean;
  getAppVersion(): Promise<string>;
  getUpdateChannel?(): Promise<AppUpdateChannel>;
  setUpdateChannel?(channel: AppUpdateChannel): Promise<AppUpdateChannel>;
  checkForUpdate(): Promise<AppUpdateInfo | null>;
  downloadUpdate(onProgress?: UpdaterProgressListener): Promise<void>;
  installAndRestart(): Promise<void>;
}

export type CreateDesktopUpdaterClientOptions = DesktopBridgeTestOptions;
export type CreateTauriUpdaterClientOptions = DesktopBridgeTestOptions;

export function computeUpdateProgress(
  downloaded: number,
  total?: number | null
): AppUpdateProgress {
  const safeDownloaded =
    typeof downloaded === 'number' && Number.isFinite(downloaded) && downloaded >= 0
      ? Math.floor(downloaded)
      : 0;
  if (typeof total === 'number' && Number.isFinite(total) && total > 0) {
    const safeTotal = Math.floor(total);
    const percent = Math.max(0, Math.min(100, Math.round((safeDownloaded / safeTotal) * 100)));
    return {
      downloaded: safeDownloaded,
      total: safeTotal,
      percent
    };
  }
  return {
    downloaded: safeDownloaded
  };
}

export function parseUpdaterError(err: unknown): {
  message: string;
  isReadOnlyVolume: boolean;
} {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const trimmed = raw.trim();
  const upperPrefix = READ_ONLY_VOLUME_PREFIX.toUpperCase();
  const prefixIdx = trimmed.toUpperCase().indexOf(upperPrefix);
  if (prefixIdx !== -1) {
    const stripped = trimmed
      .slice(prefixIdx + READ_ONLY_VOLUME_PREFIX.length)
      .trim();
    return {
      message:
        stripped.length > 0
          ? stripped
          : 'Move Fugue.app to /Applications before installing in-app updates.',
      isReadOnlyVolume: true
    };
  }
  return {
    message: trimmed.length > 0 ? trimmed : 'Failed to complete app update.',
    isReadOnlyVolume: false
  };
}

function normalizeAppUpdateInfo(raw: unknown): AppUpdateInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const version = typeof record.version === 'string' ? record.version.trim() : '';
  if (version.length === 0) {
    return null;
  }
  const currentVersion =
    typeof record.currentVersion === 'string' ? record.currentVersion.trim() : '';
  const body =
    typeof record.body === 'string' && record.body.trim().length > 0
      ? record.body
      : undefined;
  const date =
    typeof record.date === 'string' && record.date.trim().length > 0
      ? record.date.trim()
      : undefined;

  return {
    version,
    currentVersion,
    ...(body !== undefined ? { body } : {}),
    ...(date !== undefined ? { date } : {})
  };
}

/**
 * Creates the native Electron (`electron-updater`) desktop updater client.
 * Safely degrades to `{ supported: false }` in web preview / Node tests unless
 * a desktop bridge or injectable test stub is provided.
 */
export function createDesktopUpdaterClient(
  options: CreateDesktopUpdaterClientOptions = {}
): UpdaterClient {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.checkForUpdate === 'function') {
    return {
      supported: true,
      async getAppVersion(): Promise<string> {
        try {
          const version = await bridge.getAppVersion();
          return typeof version === 'string' ? version.trim() : '';
        } catch {
          return '';
        }
      },
      async getUpdateChannel(): Promise<AppUpdateChannel> {
        try {
          if (typeof bridge.getUpdateChannel === 'function') {
            const ch = await bridge.getUpdateChannel();
            return ch === 'beta' ? 'beta' : 'stable';
          }
        } catch {
          // Fall back to stable.
        }
        return 'stable';
      },
      async setUpdateChannel(channel: AppUpdateChannel): Promise<AppUpdateChannel> {
        const normalized: AppUpdateChannel = channel === 'beta' ? 'beta' : 'stable';
        if (typeof bridge.setUpdateChannel === 'function') {
          const applied = await bridge.setUpdateChannel(normalized);
          return applied === 'beta' ? 'beta' : 'stable';
        }
        return normalized;
      },
      async checkForUpdate(): Promise<AppUpdateInfo | null> {
        const info = await bridge.checkForUpdate();
        return normalizeAppUpdateInfo(info);
      },
      async downloadUpdate(onProgress?: UpdaterProgressListener): Promise<void> {
        let unlisten: (() => void) | undefined;
        if (onProgress && typeof bridge.onUpdateProgress === 'function') {
          try {
            unlisten = bridge.onUpdateProgress((payload) => {
              if (payload && typeof payload === 'object') {
                onProgress(computeUpdateProgress(payload.downloaded, payload.total));
              }
            });
          } catch {
            // Proceed even if progress listener registration fails.
          }
        }
        try {
          await bridge.downloadUpdate();
        } finally {
          try {
            unlisten?.();
          } catch {
            // Ignore cleanup errors.
          }
        }
      },
      async installAndRestart(): Promise<void> {
        await bridge.installAndRestart();
      }
    };
  }

  // Legacy injectable test invoker support (zero `@tauri-apps/api` dependency)
  if (options.invokeTauri) {
    const invokeCommand = options.invokeTauri;
    const listenEvent = options.listenTauri;
    return {
      supported: true,
      async getAppVersion(): Promise<string> {
        try {
          const version = await invokeCommand<string>('get_app_version');
          return typeof version === 'string' ? version.trim() : '';
        } catch {
          return '';
        }
      },
      async checkForUpdate(): Promise<AppUpdateInfo | null> {
        const info = await invokeCommand<AppUpdateInfo | null>('check_for_update');
        return normalizeAppUpdateInfo(info);
      },
      async downloadUpdate(onProgress?: UpdaterProgressListener): Promise<void> {
        let unlisten: (() => void) | undefined;
        if (onProgress && listenEvent) {
          try {
            unlisten = await listenEvent<UpdaterProgressPayload>(
              UPDATER_PROGRESS_EVENT,
              (event) => {
                const payload = event?.payload;
                if (payload && typeof payload === 'object') {
                  onProgress(computeUpdateProgress(payload.downloaded, payload.total));
                }
              }
            );
          } catch {
            // Proceed with download even if event listener registration fails.
          }
        }

        try {
          await invokeCommand<void>('download_app_update');
        } finally {
          try {
            unlisten?.();
          } catch {
            // Ignore listener cleanup errors.
          }
        }
      },
      async installAndRestart(): Promise<void> {
        await invokeCommand<void>('install_downloaded_update');
      }
    };
  }

  return {
    supported: false,
    async getAppVersion(): Promise<string> {
      return '';
    },
    async getUpdateChannel(): Promise<AppUpdateChannel> {
      return 'stable';
    },
    async setUpdateChannel(channel: AppUpdateChannel): Promise<AppUpdateChannel> {
      return channel === 'beta' ? 'beta' : 'stable';
    },
    async checkForUpdate(): Promise<AppUpdateInfo | null> {
      return null;
    },
    async downloadUpdate(): Promise<void> {
      return;
    },
    async installAndRestart(): Promise<void> {
      return;
    }
  };
}

/** Backward-compatible alias for `createDesktopUpdaterClient`. */
export const createTauriUpdaterClient = createDesktopUpdaterClient;

export async function getDesktopUpdateChannel(
  options: CreateDesktopUpdaterClientOptions = {}
): Promise<AppUpdateChannel> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.getUpdateChannel === 'function') {
    try {
      const ch = await bridge.getUpdateChannel();
      return ch === 'beta' ? 'beta' : 'stable';
    } catch {
      return 'stable';
    }
  }
  return 'stable';
}

export async function setDesktopUpdateChannel(
  channel: AppUpdateChannel,
  options: CreateDesktopUpdaterClientOptions = {}
): Promise<AppUpdateChannel> {
  const normalized: AppUpdateChannel = channel === 'beta' ? 'beta' : 'stable';
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.setUpdateChannel === 'function') {
    const applied = await bridge.setUpdateChannel(normalized);
    return applied === 'beta' ? 'beta' : 'stable';
  }
  return normalized;
}

/**
 * Returns the resolved Fugue application data directory path from Electron IPC,
 * or `null` when running outside the desktop shell.
 */
export async function getDataDirPath(
  options: CreateDesktopUpdaterClientOptions = {}
): Promise<string | null> {
  try {
    const bridge = getDesktopBridge(options);
    if (bridge && typeof bridge.getDataDirPath === 'function') {
      const raw = await bridge.getDataDirPath();
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      return trimmed.length > 0 ? trimmed : null;
    }
    if (options.invokeTauri) {
      const raw = await options.invokeTauri<string>('get_data_dir_path');
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      return trimmed.length > 0 ? trimmed : null;
    }
    if (hasLegacyTestIpcBridge()) {
      const raw = await invokeLegacyTestIpc<string>('get_data_dir_path');
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      return trimmed.length > 0 ? trimmed : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Reveals the Fugue application data & logs directory in Finder / OS file manager.
 * Safe no-op outside the desktop shell.
 */
export async function revealDataDir(
  options: CreateDesktopUpdaterClientOptions = {}
): Promise<void> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.revealDataDir === 'function') {
    await bridge.revealDataDir();
    return;
  }
  if (options.invokeTauri) {
    await options.invokeTauri<void>('reveal_data_dir');
    return;
  }
  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>('reveal_data_dir');
  }
}

/**
 * Synchronizes the native macOS/desktop top menu bar language via Electron IPC (`menu:set-locale`).
 * Safe no-op outside the desktop shell.
 */
export async function syncNativeMenuLocale(
  locale: string,
  options: CreateDesktopUpdaterClientOptions = {}
): Promise<void> {
  const cleanLocale = locale.trim();
  if (!cleanLocale) {
    return;
  }
  try {
    const bridge = getDesktopBridge(options);
    if (bridge && typeof bridge.setMenuLocale === 'function') {
      await bridge.setMenuLocale(cleanLocale);
      return;
    }
    if (options.invokeTauri) {
      await options.invokeTauri<void>('set_menu_locale', { locale: cleanLocale });
      return;
    }
    if (hasLegacyTestIpcBridge()) {
      await invokeLegacyTestIpc<void>('set_menu_locale', { locale: cleanLocale });
    }
  } catch {
    // Best-effort native menu sync; never fail UI rendering.
  }
}

/**
 * Subscribes to native macOS/desktop top menu bar UI actions.
 * Safely returns a no-op unsubscribe callback outside the desktop shell.
 */
export async function listenNativeMenuActions(
  listener: (actionId: string) => void,
  options: CreateDesktopUpdaterClientOptions = {}
): Promise<() => void> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.onMenuAction === 'function') {
    try {
      return bridge.onMenuAction((rawAction) => {
        if (typeof rawAction === 'string') {
          const actionId = rawAction.trim();
          if (actionId.length > 0) {
            listener(actionId);
          }
        }
      });
    } catch {
      return () => {};
    }
  }

  if (options.listenTauri) {
    try {
      return await options.listenTauri<string>(NATIVE_MENU_ACTION_EVENT, (event) => {
        if (typeof event?.payload === 'string') {
          const actionId = event.payload.trim();
          if (actionId.length > 0) {
            listener(actionId);
          }
        }
      });
    } catch {
      return () => {};
    }
  }

  return () => {};
}

/**
 * Validates and opens an `http://` or `https://` URL in the user's OS default browser.
 * Uses Electron IPC inside the desktop shell and falls back safely to
 * `window.open(..., '_blank', 'noopener,noreferrer')` outside desktop.
 */
export async function openExternalUrl(
  url: string,
  options: CreateDesktopUpdaterClientOptions = {}
): Promise<void> {
  const trimmed = url.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    throw new Error('Blocked external URL: URL must not be empty or contain control/whitespace characters.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Blocked malformed external URL: ${trimmed}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Blocked external URL scheme "${parsed.protocol}": only http:// and https:// are permitted.`
    );
  }
  if (!parsed.hostname) {
    throw new Error('Blocked external URL: missing hostname.');
  }

  const safeUrl = parsed.toString();

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.openExternalUrl === 'function') {
    await bridge.openExternalUrl(safeUrl);
    return;
  }

  if (options.invokeTauri) {
    await options.invokeTauri<void>('open_external_url', { url: safeUrl });
    return;
  }

  if (hasLegacyTestIpcBridge()) {
    await invokeLegacyTestIpc<void>('open_external_url', { url: safeUrl });
    return;
  }

  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(safeUrl, '_blank', 'noopener,noreferrer');
  }
}

export interface PickedTextFileResult {
  path: string;
  fileName: string;
  content: string;
  sizeBytes: number;
  isBinary: boolean;
}

/**
 * Backward-compatible alias returning true when running inside the native desktop shell.
 */
export function isTauriWebView(): boolean {
  return isDesktopShell();
}

/**
 * Backward-compatible text file picker wrapper delegating to `pickKbFile`.
 */
export async function pickAndReadTextFile(
  options: CreateDesktopUpdaterClientOptions = {}
): Promise<PickedTextFileResult | null> {
  const picked = await pickKbFile(options);
  if (!picked) {
    return null;
  }
  return {
    path: picked.path,
    fileName: picked.fileName,
    content: picked.content ?? '',
    sizeBytes: picked.sizeBytes,
    isBinary: picked.isBinary
  };
}
