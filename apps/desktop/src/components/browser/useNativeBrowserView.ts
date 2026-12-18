import { useCallback, useEffect, useRef, type RefObject } from 'react';
import {
  browserTabBounds,
  browserTabBoundsFast,
  browserTabNavigate,
  browserTabOpen,
  listenBrowserTitleChanged,
  listenBrowserUrlChanged
} from '../../services/native-workbench-client';
import { extractBrowserTabTitle } from './url-helpers';

export interface UseNativeBrowserViewOptions {
  tabId: string;
  nativeSupported: boolean;
  active: boolean;
  overlayActive: boolean;
  currentUrl: string | null;
  slotRef: RefObject<HTMLDivElement | null>;
  captureFreezeFrameNow: () => Promise<string | null>;
  onUrlSyncFromNative: (nextUrl: string) => void;
  onTitleSyncFromNative: (url: string, title: string) => void;
  onNavigationSettled: () => void;
}

/**
 * Owns the native Electron `WebContentsView` lifecycle for a single browser tab:
 * - Listens to native URL & title changes
 * - Captures a fresh freeze-frame PNG BEFORE hiding on occlusion / resize / annotation
 * - Syncs 1:1 DOM slot bounds via ResizeObserver, window resize, and live splitter events
 * - Hides the native view cleanly on unmount (tab close calls `browserTabClose` separately)
 */
export function useNativeBrowserView({
  tabId,
  nativeSupported,
  active,
  overlayActive,
  currentUrl,
  slotRef,
  captureFreezeFrameNow,
  onUrlSyncFromNative,
  onTitleSyncFromNative,
  onNavigationSettled
}: UseNativeBrowserViewOptions): void {
  const mountedNativeRef = useRef(false);
  const lastLoadedUrlRef = useRef<string | null>(null);

  const shouldShowNative = Boolean(active && !overlayActive && currentUrl);
  const shouldShowNativeRef = useRef(shouldShowNative);
  shouldShowNativeRef.current = shouldShowNative;
  const overlayActiveRef = useRef(overlayActive);
  overlayActiveRef.current = overlayActive;

  const onUrlSyncRef = useRef(onUrlSyncFromNative);
  onUrlSyncRef.current = onUrlSyncFromNative;
  const onTitleSyncRef = useRef(onTitleSyncFromNative);
  onTitleSyncRef.current = onTitleSyncFromNative;
  const onSettledRef = useRef(onNavigationSettled);
  onSettledRef.current = onNavigationSettled;

  // Listen to native Chromium WebContentsView URL & title changes.
  useEffect(() => {
    if (!nativeSupported) {
      return;
    }
    let disposed = false;
    let unlistenUrl: (() => void) | null = null;
    let unlistenTitle: (() => void) | null = null;

    void listenBrowserUrlChanged((ev) => {
      if (disposed || ev.tabId !== tabId) {
        return;
      }
      lastLoadedUrlRef.current = ev.url;
      onUrlSyncRef.current(ev.url);
      onSettledRef.current();
    }).then((off) => {
      if (disposed) {
        off();
      } else {
        unlistenUrl = off;
      }
    });

    void listenBrowserTitleChanged((ev) => {
      if (disposed || ev.tabId !== tabId) {
        return;
      }
      const activeUrl = lastLoadedUrlRef.current;
      if (activeUrl && ev.title) {
        onTitleSyncRef.current(activeUrl, ev.title || extractBrowserTabTitle(activeUrl));
        onSettledRef.current();
      }
    }).then((off) => {
      if (disposed) {
        off();
      } else {
        unlistenTitle = off;
      }
    });

    return () => {
      disposed = true;
      unlistenUrl?.();
      unlistenTitle?.();
    };
  }, [nativeSupported, tabId]);

  const syncNativeWebview = useCallback(() => {
    if (!nativeSupported) {
      return;
    }
    const slot = slotRef.current;
    const canShow = Boolean(active && !overlayActive && currentUrl && slot);

    if (!canShow) {
      if (mountedNativeRef.current) {
        // Capture a fresh freeze-frame PNG BEFORE hiding native WebContentsView so
        // modals, splitter drags, and region annotation transition with zero blackout flash.
        if (active && overlayActive && currentUrl) {
          void captureFreezeFrameNow().finally(() => {
            if (!shouldShowNativeRef.current) {
              void browserTabBounds({
                tabId,
                x: 0,
                y: 0,
                width: 1,
                height: 1,
                visible: false
              }).catch(() => undefined);
            }
          });
        } else {
          void browserTabBounds({
            tabId,
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            visible: false
          }).catch(() => undefined);
        }
      }
      return;
    }

    const rect = slot!.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) {
      return;
    }

    if (!mountedNativeRef.current) {
      mountedNativeRef.current = true;
      lastLoadedUrlRef.current = currentUrl!;
      void browserTabOpen({
        tabId,
        url: currentUrl!,
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height
      })
        .then(() => {
          onSettledRef.current();
        })
        .catch(() => {
          mountedNativeRef.current = false;
        });
      return;
    }

    if (lastLoadedUrlRef.current !== currentUrl) {
      lastLoadedUrlRef.current = currentUrl!;
      void browserTabNavigate({ tabId, url: currentUrl! }).catch(() => undefined);
    }

    browserTabBoundsFast({
      tabId,
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
      visible: true
    });
  }, [active, captureFreezeFrameNow, currentUrl, nativeSupported, overlayActive, slotRef, tabId]);

  // Keep native Chromium WebContentsView locked 1:1 to DOM slot across resizes & layout transitions.
  useEffect(() => {
    syncNativeWebview();
    if (!nativeSupported) {
      return;
    }
    const slot = slotRef.current;
    if (!slot) {
      return;
    }

    let rafId = 0;
    const scheduleSync = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
      }
      rafId = requestAnimationFrame(() => syncNativeWebview());
    };

    const handleLiveSplitterBounds = () => {
      if (!mountedNativeRef.current || !shouldShowNativeRef.current || overlayActiveRef.current) {
        return;
      }
      const rect = slot.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) {
        return;
      }
      browserTabBoundsFast({
        tabId,
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        visible: true
      });
    };

    const observer = new ResizeObserver(scheduleSync);
    observer.observe(slot);
    window.addEventListener('resize', scheduleSync);
    window.addEventListener('fugue:workbench-width-live', handleLiveSplitterBounds);
    window.addEventListener('fugue:workbench-resize-end', scheduleSync);

    const postTransitionTimer = window.setTimeout(scheduleSync, 240);

    return () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
      }
      window.clearTimeout(postTransitionTimer);
      observer.disconnect();
      window.removeEventListener('resize', scheduleSync);
      window.removeEventListener('fugue:workbench-width-live', handleLiveSplitterBounds);
      window.removeEventListener('fugue:workbench-resize-end', scheduleSync);
    };
  }, [active, currentUrl, nativeSupported, overlayActive, slotRef, syncNativeWebview, tabId]);

  // Hide child WebContentsView immediately on unmount (tab close calls browserTabClose separately).
  useEffect(() => {
    return () => {
      if (nativeSupported && mountedNativeRef.current) {
        void browserTabBounds({
          tabId,
          x: 0,
          y: 0,
          width: 1,
          height: 1,
          visible: false
        }).catch(() => undefined);
      }
    };
  }, [nativeSupported, tabId]);
}
