import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowClockwise,
  ArrowLeft,
  ArrowRight,
  ArrowSquareOut,
  Code,
  Globe
} from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../i18n';
import {
  browserCapturePreview,
  browserTabAction,
  browserTabBounds,
  browserTabBoundsFast,
  browserTabNavigate,
  browserTabOpen,
  isNativeBrowserSupported,
  listenBrowserTitleChanged,
  listenBrowserUrlChanged
} from '../services/native-workbench-client';
import { openExternalUrl } from '../services/updater-client';

export interface BrowserPaneProps {
  locale: EffectiveLocale;
  tabId: string;
  url?: string;
  active: boolean;
  occluded: boolean;
  resizing?: boolean;
  onUrlChange: (nextUrl: string, nextTitle?: string) => void;
}

export function normalizeBrowserUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  let candidate = trimmed;
  if (/^\d{2,5}(\/.*)?$/.test(candidate)) {
    candidate = `http://localhost:${candidate}`;
  } else if (/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/.*)?$/i.test(candidate)) {
    candidate = `http://${candidate}`;
  } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractBrowserTabTitle(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./i, '');
    return parsed.port ? `${host}:${parsed.port}` : host || url;
  } catch {
    return url;
  }
}

export function BrowserPane({
  locale,
  tabId,
  url,
  active,
  occluded,
  resizing = false,
  onUrlChange
}: BrowserPaneProps) {
  const m = getMessages(locale);
  const nativeSupported = isNativeBrowserSupported();
  const [urlInput, setUrlInput] = useState(() => url ?? '');
  const [currentUrl, setCurrentUrl] = useState<string | null>(() =>
    url ? (normalizeBrowserUrl(url) ?? url) : null
  );
  const [reloadNonce, setReloadNonce] = useState(0);
  const [previewSnapshotUrl, setPreviewSnapshotUrl] = useState<string | null>(null);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const mountedNativeRef = useRef(false);
  const lastLoadedUrlRef = useRef<string | null>(null);
  const occludedRef = useRef(occluded);
  occludedRef.current = occluded;
  const onUrlChangeRef = useRef(onUrlChange);
  onUrlChangeRef.current = onUrlChange;

  // Sync external URL updates (e.g. ui.open_url or launcher morph)
  useEffect(() => {
    if (!url) {
      return;
    }
    const normalized = normalizeBrowserUrl(url) ?? url;
    setUrlInput(normalized);
    setCurrentUrl((prev) => (prev === normalized ? prev : normalized));
  }, [url]);

  // Listen to native Chromium WebContentsView URL & title changes to keep address bar & tab title live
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
      setUrlInput(ev.url);
      setCurrentUrl(ev.url);
      onUrlChangeRef.current(ev.url, extractBrowserTabTitle(ev.url));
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
        onUrlChangeRef.current(activeUrl, ev.title);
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
    const shouldShow = Boolean(active && !occluded && currentUrl && slot);

    if (!shouldShow) {
      if (mountedNativeRef.current) {
        // UX-02: Capture frozen PNG frame before hiding native WebContentsView when occluded by a
        // popover/dialog so overlapping menus render cleanly above the page with zero black flash.
        if (occluded && active && currentUrl) {
          void browserCapturePreview(tabId)
            .then((snap) => {
              if (snap && occludedRef.current) {
                setPreviewSnapshotUrl(snap);
              }
            })
            .catch(() => undefined)
            .finally(() => {
              if (occludedRef.current) {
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
          setPreviewSnapshotUrl(null);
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

    setPreviewSnapshotUrl(null);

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
      }).catch(() => {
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
  }, [active, currentUrl, nativeSupported, occluded, tabId]);

  // Keep native Chromium WebContentsView locked 1:1 to DOM slot across live splitter drag & resizes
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

    // Synchronous same-frame fast path during live 120 FPS splitter dragging (zero black screen)
    const handleLiveSplitterWidth = () => {
      if (!mountedNativeRef.current || !active || occluded || !currentUrl) {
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
    window.addEventListener('fugue:workbench-width-live', handleLiveSplitterWidth);
    window.addEventListener('fugue:workbench-resize-end', handleLiveSplitterWidth);

    // Extra delayed sync after 240ms to catch end of 220ms CSS grid-template-columns sidebar slide
    const postTransitionTimer = window.setTimeout(scheduleSync, 240);

    return () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
      }
      window.clearTimeout(postTransitionTimer);
      observer.disconnect();
      window.removeEventListener('resize', scheduleSync);
      window.removeEventListener('fugue:workbench-width-live', handleLiveSplitterWidth);
      window.removeEventListener('fugue:workbench-resize-end', handleLiveSplitterWidth);
    };
  }, [active, currentUrl, nativeSupported, occluded, syncNativeWebview, tabId]);

  // Hide child WKWebView immediately on unmount (tab close calls browserTabClose separately)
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

  const handleNavigate = (raw: string) => {
    const normalized = normalizeBrowserUrl(raw);
    if (!normalized) {
      return;
    }
    setUrlInput(normalized);
    setCurrentUrl(normalized);
    setReloadNonce((prev) => prev + 1);
    onUrlChange(normalized, extractBrowserTabTitle(normalized));
  };

  const handleAction = (action: 'back' | 'forward' | 'reload' | 'devtools') => {
    if (!currentUrl) {
      return;
    }
    if (nativeSupported) {
      void browserTabAction({ tabId, action }).catch(() => undefined);
    } else if (action === 'reload') {
      setReloadNonce((prev) => prev + 1);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-workbench)]">
      {/* Minimal 40px Codex Address Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleNavigate(urlInput);
        }}
        className="flex h-[40px] shrink-0 items-center gap-1 border-b border-[var(--edge-whisper)] px-2.5"
      >
        <button
          type="button"
          disabled={!currentUrl || !nativeSupported}
          aria-label={m.rightPanel.browser.back}
          title={m.rightPanel.browser.back}
          onClick={() => handleAction('back')}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30 transition-colors cursor-pointer"
        >
          <ArrowLeft size={14} weight="regular" aria-hidden="true" />
        </button>

        <button
          type="button"
          disabled={!currentUrl || !nativeSupported}
          aria-label={m.rightPanel.browser.forward}
          title={m.rightPanel.browser.forward}
          onClick={() => handleAction('forward')}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30 transition-colors cursor-pointer"
        >
          <ArrowRight size={14} weight="regular" aria-hidden="true" />
        </button>

        <button
          type="button"
          disabled={!currentUrl}
          aria-label={m.rightPanel.browser.reload}
          title={m.rightPanel.browser.reload}
          onClick={() => handleAction('reload')}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30 transition-colors cursor-pointer"
        >
          <ArrowClockwise size={14} weight="regular" aria-hidden="true" />
        </button>

        <input
          type="text"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          placeholder={m.rightPanel.browser.urlPlaceholder}
          aria-label={m.rightPanel.browser.urlPlaceholder}
          className="mx-1 h-7 min-w-0 flex-1 rounded-full bg-[var(--surface-field)] px-3 font-mono text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--edge-subtle)]"
        />

        {nativeSupported && (
          <button
            type="button"
            disabled={!currentUrl}
            aria-label={m.rightPanel.browser.devtools}
            title={m.rightPanel.browser.devtools}
            onClick={() => handleAction('devtools')}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30 transition-colors cursor-pointer"
          >
            <Code size={14} weight="regular" aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          disabled={!currentUrl}
          aria-label={m.rightPanel.browser.openExternal}
          title={m.rightPanel.browser.openExternal}
          onClick={() => {
            if (currentUrl) {
              void openExternalUrl(currentUrl).catch(() => undefined);
            }
          }}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30 transition-colors cursor-pointer"
        >
          <ArrowSquareOut size={14} weight="regular" aria-hidden="true" />
        </button>
      </form>

      {/* Native Child WKWebView Mount Slot (or iframe fallback in web preview) */}
      {!currentUrl ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <Globe size={24} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
          <div className="flex flex-col gap-1">
            <p className="text-[13.5px] font-medium text-[var(--ink-primary)]">
              {m.rightPanel.browser.emptyTitle}
            </p>
            <p className="max-w-[300px] text-[12px] leading-relaxed text-[var(--ink-muted)]">
              {m.rightPanel.browser.emptyHint}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
            {['http://localhost:3000', 'http://localhost:5173', 'http://localhost:8080'].map(
              (preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => handleNavigate(preset)}
                  className="rounded-lg bg-[var(--surface-elevated)] px-2.5 py-1 font-mono text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                >
                  {preset.replace(/^http:\/\//, '')}
                </button>
              )
            )}
          </div>
        </div>
      ) : nativeSupported ? (
        <div
          ref={slotRef}
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[var(--surface-canvas)]"
        >
          {occluded && previewSnapshotUrl && (
            <img
              src={previewSnapshotUrl}
              alt=""
              data-browser-occlusion-snapshot="true"
              className="pointer-events-none h-full w-full select-none object-cover object-top"
            />
          )}
        </div>
      ) : (
        <div ref={slotRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <iframe
            key={`${currentUrl}-${reloadNonce}`}
            src={currentUrl}
            title={m.rightPanel.tabs.browser}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            className={`min-h-0 flex-1 w-full border-0 bg-white ${occluded || resizing ? 'pointer-events-none' : ''}`}
          />
        </div>
      )}
    </div>
  );
}
