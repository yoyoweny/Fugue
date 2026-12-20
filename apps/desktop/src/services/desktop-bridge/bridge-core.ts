import type { DesktopBridgeTestOptions, FugueDesktopApi } from './types';

export function getDesktopBridge(
  options?: Pick<DesktopBridgeTestOptions, 'desktopBridge'>
): FugueDesktopApi | null {
  if (options?.desktopBridge) {
    return options.desktopBridge as FugueDesktopApi;
  }
  if (typeof window !== 'undefined' && typeof window === 'object' && window.fugueDesktop) {
    return window.fugueDesktop;
  }
  return null;
}

export function hasLegacyTestIpcBridge(): boolean {
  if (typeof window === 'undefined' || typeof window !== 'object') {
    return false;
  }
  return '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
}

export function isElectronShell(
  options?: Pick<DesktopBridgeTestOptions, 'desktopBridge'>
): boolean {
  return getDesktopBridge(options) !== null;
}

export function isDesktopShell(
  options?: Pick<DesktopBridgeTestOptions, 'desktopBridge' | 'invokeTauri'>
): boolean {
  return Boolean(options?.invokeTauri) || isElectronShell(options) || hasLegacyTestIpcBridge();
}

export function isMacDesktopShell(
  options?: Pick<DesktopBridgeTestOptions, 'desktopBridge'>
): boolean {
  if (!isDesktopShell(options)) {
    return false;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.platform === 'string') {
    return bridge.platform === 'darwin';
  }
  return typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);
}

export function isWindowsDesktopShell(
  options?: Pick<DesktopBridgeTestOptions, 'desktopBridge'>
): boolean {
  if (!isDesktopShell(options)) {
    return false;
  }
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.platform === 'string') {
    return bridge.platform === 'win32';
  }
  return typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent);
}

/**
 * Invokes a legacy `window.__TAURI_INTERNALS__.invoke` test stub without importing `@tauri-apps/api`.
 */
export async function invokeLegacyTestIpc<T>(
  command: string,
  args?: Record<string, unknown>
): Promise<T> {
  if (
    typeof window !== 'undefined' &&
    typeof window === 'object' &&
    typeof window.__TAURI_INTERNALS__?.invoke === 'function'
  ) {
    return window.__TAURI_INTERNALS__.invoke<T>(command, args);
  }
  throw new Error(`Desktop runtime channel unavailable for command "${command}".`);
}
