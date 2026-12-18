import { getDesktopBridge } from './bridge-core';
import type { DesktopBridgeTestOptions } from './types';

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
