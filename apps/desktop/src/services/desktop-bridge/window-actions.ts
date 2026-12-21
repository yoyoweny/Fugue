import { getDesktopBridge } from './bridge-core';
import type {
  DesktopBridgeTestOptions,
  DesktopContextMenuPopupParams
} from './types';

export async function windowMinimize(
  options: Pick<DesktopBridgeTestOptions, 'desktopBridge'> = {}
): Promise<void> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.windowMinimize === 'function') {
    await bridge.windowMinimize();
  }
}

export async function windowToggleMaximize(
  options: Pick<DesktopBridgeTestOptions, 'desktopBridge'> = {}
): Promise<boolean> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.windowToggleMaximize === 'function') {
    return Boolean(await bridge.windowToggleMaximize());
  }
  return false;
}

export async function windowClose(
  options: Pick<DesktopBridgeTestOptions, 'desktopBridge'> = {}
): Promise<void> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.windowClose === 'function') {
    await bridge.windowClose();
  }
}

export async function windowIsMaximized(
  options: Pick<DesktopBridgeTestOptions, 'desktopBridge'> = {}
): Promise<boolean> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.windowIsMaximized === 'function') {
    return Boolean(await bridge.windowIsMaximized());
  }
  return false;
}

export function listenWindowMaximizedChanged(
  listener: (maximized: boolean) => void,
  options: Pick<DesktopBridgeTestOptions, 'desktopBridge'> = {}
): () => void {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.onWindowMaximizedChanged === 'function') {
    try {
      return bridge.onWindowMaximizedChanged((value) => listener(Boolean(value)));
    } catch {
      return () => {};
    }
  }
  return () => {};
}

export async function openExternalUrl(
  url: string,
  options: Pick<DesktopBridgeTestOptions, 'desktopBridge'> = {}
): Promise<void> {
  const trimmed = url.trim();
  if (!trimmed) {
    return;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return;
    }
  } catch {
    return;
  }

  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.openExternalUrl === 'function') {
    await bridge.openExternalUrl(trimmed);
    return;
  }

  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(trimmed, '_blank', 'noopener,noreferrer');
  }
}

export function isNativeContextMenuSupported(
  options: Pick<DesktopBridgeTestOptions, 'desktopBridge'> = {}
): boolean {
  const bridge = getDesktopBridge(options);
  return Boolean(bridge && typeof bridge.popupContextMenu === 'function');
}

/**
 * Displays a native OS context menu via Electron `menu:popupContextMenu` IPC so menus float
 * cleanly above native `WebContentsView` surfaces with zero DOM occlusion.
 */
export async function popupNativeContextMenu(
  params: DesktopContextMenuPopupParams,
  options: Pick<DesktopBridgeTestOptions, 'desktopBridge'> = {}
): Promise<string | null> {
  const bridge = getDesktopBridge(options);
  if (!bridge || typeof bridge.popupContextMenu !== 'function') {
    return null;
  }
  try {
    const selected = await bridge.popupContextMenu({
      items: params.items,
      ...(typeof params.x === 'number' && Number.isFinite(params.x)
        ? { x: Math.max(0, Math.round(params.x)) }
        : {}),
      ...(typeof params.y === 'number' && Number.isFinite(params.y)
        ? { y: Math.max(0, Math.round(params.y)) }
        : {})
    });
    if (typeof selected === 'string') {
      const trimmed = selected.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    return null;
  } catch {
    return null;
  }
}
