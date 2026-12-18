import { getDesktopBridge } from '../desktop-bridge';
import type {
  FindInPageOptions,
  FoundInPageEvent,
  NativeWorkbenchClientOptions
} from './types';

export function isNativeFindInPageSupported(options: NativeWorkbenchClientOptions = {}): boolean {
  const bridge = getDesktopBridge(options);
  return Boolean(bridge && typeof bridge.findInPage === 'function');
}

export async function findInPage(
  text: string,
  findOptions?: FindInPageOptions,
  options: NativeWorkbenchClientOptions = {}
): Promise<number> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.findInPage === 'function') {
    return bridge.findInPage(text, findOptions);
  }
  return 0;
}

export async function stopFindInPage(
  action: 'clearSelection' | 'keepSelection' | 'activateSelection' = 'clearSelection',
  options: NativeWorkbenchClientOptions = {}
): Promise<void> {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.stopFindInPage === 'function') {
    await bridge.stopFindInPage(action);
  }
}

export function listenFoundInPage(
  listener: (event: FoundInPageEvent) => void,
  options: NativeWorkbenchClientOptions = {}
): () => void {
  const bridge = getDesktopBridge(options);
  if (bridge && typeof bridge.onFoundInPage === 'function') {
    try {
      return bridge.onFoundInPage((payload) => {
        if (payload && typeof payload === 'object') {
          listener({
            activeMatchOrdinal:
              typeof payload.activeMatchOrdinal === 'number' ? payload.activeMatchOrdinal : 0,
            matches: typeof payload.matches === 'number' ? payload.matches : 0,
            finalUpdate: Boolean(payload.finalUpdate)
          });
        }
      });
    } catch {
      return () => {};
    }
  }
  return () => {};
}
