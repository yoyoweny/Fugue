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
  checkForUpdate(): Promise<AppUpdateInfo | null>;
  downloadUpdate(onProgress?: UpdaterProgressListener): Promise<void>;
  installAndRestart(): Promise<void>;
}

export interface CreateTauriUpdaterClientOptions {
  /** Optional injectable Tauri IPC invoker for deterministic tests. */
  invokeTauri?: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  /** Optional injectable Tauri event listener for deterministic tests. */
  listenTauri?: <T>(
    event: string,
    handler: (event: { payload: T }) => void
  ) => Promise<() => void>;
}

function isRunningInsideTauriWebView(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window === 'object' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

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
 * Creates the Tauri 2 native updater IPC client.
 * Safely degrades to `{ supported: false }` outside Tauri WebView (web preview / Node tests).
 */
export function createTauriUpdaterClient(
  options: CreateTauriUpdaterClientOptions = {}
): UpdaterClient {
  const supported = Boolean(options.invokeTauri || isRunningInsideTauriWebView());
  if (!supported) {
    return {
      supported: false,
      async getAppVersion(): Promise<string> {
        return '';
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

  const invokeCommand = async <T>(
    command: string,
    args?: Record<string, unknown>
  ): Promise<T> => {
    if (options.invokeTauri) {
      return options.invokeTauri<T>(command, args);
    }
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<T>(command, args);
  };

  const listenEvent = async <T>(
    event: string,
    handler: (event: { payload: T }) => void
  ): Promise<() => void> => {
    if (options.listenTauri) {
      return options.listenTauri<T>(event, handler);
    }
    const { listen } = await import('@tauri-apps/api/event');
    return listen<T>(event, handler);
  };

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
      if (onProgress) {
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

/**
 * Returns the resolved Fugue application data directory path from Tauri IPC (`get_data_dir_path`),
 * or `null` when running outside Tauri WebView.
 */
export async function getDataDirPath(
  options: CreateTauriUpdaterClientOptions = {}
): Promise<string | null> {
  if (!options.invokeTauri && !isRunningInsideTauriWebView()) {
    return null;
  }
  try {
    const raw = options.invokeTauri
      ? await options.invokeTauri<string>('get_data_dir_path')
      : await (await import('@tauri-apps/api/core')).invoke<string>('get_data_dir_path');
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Reveals the Fugue application data & logs directory in Finder / OS file manager (`reveal_data_dir`).
 * Safe no-op outside Tauri WebView.
 */
export async function revealDataDir(
  options: CreateTauriUpdaterClientOptions = {}
): Promise<void> {
  if (!options.invokeTauri && !isRunningInsideTauriWebView()) {
    return;
  }
  if (options.invokeTauri) {
    await options.invokeTauri<void>('reveal_data_dir');
    return;
  }
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke<void>('reveal_data_dir');
}

/**
 * Synchronizes the native macOS/desktop top menu bar language via Tauri IPC (`set_menu_locale`).
 * Safe no-op outside Tauri WebView.
 */
export async function syncNativeMenuLocale(
  locale: string,
  options: CreateTauriUpdaterClientOptions = {}
): Promise<void> {
  const cleanLocale = locale.trim();
  if (!cleanLocale) {
    return;
  }
  if (!options.invokeTauri && !isRunningInsideTauriWebView()) {
    return;
  }
  try {
    if (options.invokeTauri) {
      await options.invokeTauri<void>('set_menu_locale', { locale: cleanLocale });
      return;
    }
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke<void>('set_menu_locale', { locale: cleanLocale });
  } catch {
    // Best-effort native menu sync; never fail UI rendering.
  }
}

/**
 * Subscribes to native macOS/desktop top menu bar UI actions emitted on `'menu://action'`.
 * Safely returns a no-op unsubscribe callback outside Tauri WebView.
 */
export async function listenNativeMenuActions(
  listener: (actionId: string) => void,
  options: CreateTauriUpdaterClientOptions = {}
): Promise<() => void> {
  if (!options.listenTauri && !isRunningInsideTauriWebView()) {
    return () => {};
  }
  const handler = (event: { payload: string }): void => {
    if (typeof event?.payload === 'string') {
      const actionId = event.payload.trim();
      if (actionId.length > 0) {
        listener(actionId);
      }
    }
  };
  try {
    if (options.listenTauri) {
      return await options.listenTauri<string>(NATIVE_MENU_ACTION_EVENT, handler);
    }
    const { listen } = await import('@tauri-apps/api/event');
    return await listen<string>(NATIVE_MENU_ACTION_EVENT, handler);
  } catch {
    return () => {};
  }
}

/**
 * Validates and opens an `http://` or `https://` URL in the user's OS default browser.
 * Uses Tauri IPC (`open_external_url`) inside the desktop shell and falls back safely to
 * `window.open(..., '_blank', 'noopener,noreferrer')` outside Tauri.
 */
export async function openExternalUrl(
  url: string,
  options: CreateTauriUpdaterClientOptions = {}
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

  if (options.invokeTauri) {
    await options.invokeTauri<void>('open_external_url', { url: safeUrl });
    return;
  }

  if (isRunningInsideTauriWebView()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke<void>('open_external_url', { url: safeUrl });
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
 * Returns true when running inside the native Tauri desktop WebView.
 */
export function isTauriWebView(): boolean {
  return isRunningInsideTauriWebView();
}

/**
 * Opens a native OS file picker and reads a local text/Markdown file via Tauri IPC
 * (`pick_and_read_text_file`), bypassing macOS WKWebView `<input type="file">` quirks.
 * Returns `null` when outside Tauri or when the user cancels the dialog.
 */
export async function pickAndReadTextFile(
  options: CreateTauriUpdaterClientOptions = {}
): Promise<PickedTextFileResult | null> {
  if (!options.invokeTauri && !isRunningInsideTauriWebView()) {
    return null;
  }

  const raw = options.invokeTauri
    ? await options.invokeTauri<PickedTextFileResult | null>('pick_and_read_text_file')
    : await (await import('@tauri-apps/api/core')).invoke<PickedTextFileResult | null>(
        'pick_and_read_text_file'
      );

  if (!raw || typeof raw !== 'object') {
    return null;
  }

  const path = typeof raw.path === 'string' ? raw.path : '';
  const fileName =
    typeof raw.fileName === 'string' && raw.fileName.trim().length > 0
      ? raw.fileName.trim()
      : path.split(/[\\/]/).pop() ?? 'document.txt';

  return {
    path,
    fileName,
    content: typeof raw.content === 'string' ? raw.content : '',
    sizeBytes: typeof raw.sizeBytes === 'number' && Number.isFinite(raw.sizeBytes) ? raw.sizeBytes : 0,
    isBinary: Boolean(raw.isBinary)
  };
}
