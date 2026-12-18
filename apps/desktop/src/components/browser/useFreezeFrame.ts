import { useCallback, useEffect, useRef, useState } from 'react';
import { browserCapturePreview } from '../../services/native-workbench-client';

const MAX_CACHED_FREEZE_FRAMES = 16;
const PROACTIVE_CAPTURE_DELAY_MS = 450;

const freezeFrameMemoryCache = new Map<string, string>();

export function getCachedFreezeFrame(tabId: string): string | null {
  return freezeFrameMemoryCache.get(tabId) ?? null;
}

export function setCachedFreezeFrame(tabId: string, dataUrl: string): void {
  const cleanId = tabId.trim();
  if (!cleanId || !dataUrl.startsWith('data:image/')) {
    return;
  }
  if (freezeFrameMemoryCache.has(cleanId)) {
    freezeFrameMemoryCache.delete(cleanId);
  }
  freezeFrameMemoryCache.set(cleanId, dataUrl);
  while (freezeFrameMemoryCache.size > MAX_CACHED_FREEZE_FRAMES) {
    const oldestKey = freezeFrameMemoryCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    freezeFrameMemoryCache.delete(oldestKey);
  }
}

export function clearCachedFreezeFrame(tabId?: string): void {
  if (tabId === undefined) {
    freezeFrameMemoryCache.clear();
    return;
  }
  freezeFrameMemoryCache.delete(tabId);
}

export interface UseFreezeFrameOptions {
  tabId: string;
  nativeSupported: boolean;
  active: boolean;
  hasUrl: boolean;
  overlayActive: boolean;
  navigationVersion: number;
}

export interface UseFreezeFrameResult {
  freezeFrameDataUrl: string | null;
  capturingFreezeFrame: boolean;
  captureFreezeFrameNow: () => Promise<string | null>;
}

/**
 * Maintains a warm freeze-frame PNG snapshot for a native browser tab:
 * 1. Proactively captures ~450ms after navigation/title/mount settles so a warm
 *    snapshot is already ready BEFORE occlusion, splitter drag, or annotation starts.
 * 2. Deduplicates on-demand captures and never overwrites a warm cached frame with null.
 */
export function useFreezeFrame({
  tabId,
  nativeSupported,
  active,
  hasUrl,
  overlayActive,
  navigationVersion
}: UseFreezeFrameOptions): UseFreezeFrameResult {
  const [freezeFrameDataUrl, setFreezeFrameDataUrl] = useState<string | null>(() =>
    getCachedFreezeFrame(tabId)
  );
  const [capturingFreezeFrame, setCapturingFreezeFrame] = useState(false);

  const tabIdRef = useRef(tabId);
  tabIdRef.current = tabId;
  const mountedRef = useRef(true);
  const latestFrameRef = useRef<string | null>(freezeFrameDataUrl);
  latestFrameRef.current = freezeFrameDataUrl;
  const inflightCaptureRef = useRef<Promise<string | null> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Re-sync cached frame when switching tabId or clearing URL.
  useEffect(() => {
    if (!hasUrl) {
      setFreezeFrameDataUrl(null);
      return;
    }
    const cached = getCachedFreezeFrame(tabId);
    setFreezeFrameDataUrl(cached);
  }, [tabId, hasUrl]);

  const captureFreezeFrameNow = useCallback((): Promise<string | null> => {
    const targetTabId = tabIdRef.current;
    if (!nativeSupported || !hasUrl || !targetTabId) {
      return Promise.resolve(latestFrameRef.current);
    }
    if (inflightCaptureRef.current) {
      return inflightCaptureRef.current;
    }

    setCapturingFreezeFrame(true);
    const pending = browserCapturePreview(targetTabId)
      .then((snap) => {
        if (snap && snap.startsWith('data:image/')) {
          setCachedFreezeFrame(targetTabId, snap);
          if (mountedRef.current && tabIdRef.current === targetTabId) {
            latestFrameRef.current = snap;
            setFreezeFrameDataUrl(snap);
          }
          return snap;
        }
        return latestFrameRef.current;
      })
      .catch(() => latestFrameRef.current)
      .finally(() => {
        inflightCaptureRef.current = null;
        if (mountedRef.current) {
          setCapturingFreezeFrame(false);
        }
      });

    inflightCaptureRef.current = pending;
    return pending;
  }, [hasUrl, nativeSupported]);

  // Proactive warm capture after initial mount, URL/title settle, or exiting overlay/resize.
  useEffect(() => {
    if (!nativeSupported || !active || !hasUrl || overlayActive) {
      return;
    }
    const timer = window.setTimeout(() => {
      void captureFreezeFrameNow();
    }, PROACTIVE_CAPTURE_DELAY_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [active, captureFreezeFrameNow, hasUrl, nativeSupported, navigationVersion, overlayActive]);

  return {
    freezeFrameDataUrl,
    capturingFreezeFrame,
    captureFreezeFrameNow
  };
}
