import { getDesktopBridge } from '../desktop-bridge';
import { computeUpdateProgress, normalizeAppUpdateInfo } from './error-progress';
import {
  UPDATER_PROGRESS_EVENT,
  type AppUpdateChannel,
  type AppUpdateInfo,
  type CreateDesktopUpdaterClientOptions,
  type UpdaterClient,
  type UpdaterProgressListener,
  type UpdaterProgressPayload
} from './types';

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
