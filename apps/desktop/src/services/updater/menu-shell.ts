import {
  getDesktopBridge,
  hasLegacyTestIpcBridge,
  invokeLegacyTestIpc,
  isDesktopShell,
  pickKbFile
} from '../desktop-bridge';
import {
  NATIVE_MENU_ACTION_EVENT,
  type CreateDesktopUpdaterClientOptions,
  type PickedTextFileResult
} from './types';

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
    throw new Error(
      'Blocked external URL: URL must not be empty or contain control/whitespace characters.'
    );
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
