import { useCallback, useEffect, useRef, useState } from 'react';
import { Globe } from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../i18n';
import { browserTabAction, isNativeBrowserSupported } from '../services/native-workbench-client';
import { openExternalUrl } from '../services/updater-client';
import { BrowserAnnotationOverlay } from './browser/BrowserAnnotationOverlay';
import { BrowserToolbar, type BrowserNavAction } from './browser/BrowserToolbar';
import type {
  BrowserAnnotationPayload,
  BrowserAnnotationRect
} from './browser/annotation-helpers';
import { extractBrowserTabTitle, normalizeBrowserUrl } from './browser/url-helpers';
import { useFreezeFrame } from './browser/useFreezeFrame';
import { useNativeBrowserView } from './browser/useNativeBrowserView';

export { extractBrowserTabTitle, normalizeBrowserUrl };
export type { BrowserAnnotationPayload, BrowserAnnotationRect };

export interface BrowserPaneProps {
  locale: EffectiveLocale;
  tabId: string;
  url?: string;
  active: boolean;
  occluded: boolean;
  resizing?: boolean;
  reloadSignal?: number;
  onUrlChange: (nextUrl: string, nextTitle?: string) => void;
  onAttachAnnotation?: (payload: BrowserAnnotationPayload) => void;
}

const LOCALHOST_PRESETS = [
  'http://localhost:3000',
  'http://localhost:5173',
  'http://localhost:8080'
] as const;

export function BrowserPane({
  locale,
  tabId,
  url,
  active,
  occluded,
  resizing = false,
  reloadSignal = 0,
  onUrlChange,
  onAttachAnnotation
}: BrowserPaneProps) {
  const m = getMessages(locale);
  const nativeSupported = isNativeBrowserSupported();
  const [urlInput, setUrlInput] = useState(() => url ?? '');
  const [currentUrl, setCurrentUrl] = useState<string | null>(() =>
    url ? (normalizeBrowserUrl(url) ?? url) : null
  );
  const [reloadNonce, setReloadNonce] = useState(0);
  const [navigationVersion, setNavigationVersion] = useState(0);
  const [annotating, setAnnotating] = useState(false);

  const slotRef = useRef<HTMLDivElement | null>(null);
  const onUrlChangeRef = useRef(onUrlChange);
  onUrlChangeRef.current = onUrlChange;

  const overlayActive = occluded || resizing || annotating;

  const { freezeFrameDataUrl, capturingFreezeFrame, captureFreezeFrameNow } = useFreezeFrame({
    tabId,
    nativeSupported,
    active,
    hasUrl: Boolean(currentUrl),
    overlayActive,
    navigationVersion
  });

  const bumpNavigationVersion = useCallback(() => {
    setNavigationVersion((prev) => prev + 1);
  }, []);

  const handleUrlSyncFromNative = useCallback((nextUrl: string) => {
    setUrlInput(nextUrl);
    setCurrentUrl(nextUrl);
    onUrlChangeRef.current(nextUrl, extractBrowserTabTitle(nextUrl));
  }, []);

  const handleTitleSyncFromNative = useCallback((activeUrl: string, title: string) => {
    onUrlChangeRef.current(activeUrl, title);
  }, []);

  useNativeBrowserView({
    tabId,
    nativeSupported,
    active,
    overlayActive,
    currentUrl,
    slotRef,
    captureFreezeFrameNow,
    onUrlSyncFromNative: handleUrlSyncFromNative,
    onTitleSyncFromNative: handleTitleSyncFromNative,
    onNavigationSettled: bumpNavigationVersion
  });

  // Sync external URL updates (e.g. ui.open_url or launcher morph).
  useEffect(() => {
    if (!url) {
      return;
    }
    const normalized = normalizeBrowserUrl(url) ?? url;
    setUrlInput(normalized);
    setCurrentUrl((prev) => (prev === normalized ? prev : normalized));
    setNavigationVersion((v) => v + 1);
  }, [url]);

  // Exit annotation overlay cleanly when switching tabs or clearing URL.
  useEffect(() => {
    if (!active || !currentUrl) {
      setAnnotating(false);
    }
  }, [active, currentUrl, tabId]);

  // Honor external reload triggers (e.g. workbench tab context menu "Refresh") in web preview fallback.
  useEffect(() => {
    if (reloadSignal > 0 && currentUrl && !nativeSupported) {
      setReloadNonce((prev) => prev + 1);
      setNavigationVersion((v) => v + 1);
    }
  }, [reloadSignal, currentUrl, nativeSupported]);

  const handleNavigate = (raw: string) => {
    const normalized = normalizeBrowserUrl(raw);
    if (!normalized) {
      return;
    }
    setAnnotating(false);
    setUrlInput(normalized);
    setCurrentUrl(normalized);
    setReloadNonce((prev) => prev + 1);
    setNavigationVersion((v) => v + 1);
    onUrlChange(normalized, extractBrowserTabTitle(normalized));
  };

  const handleNavAction = (action: BrowserNavAction) => {
    if (!currentUrl) {
      return;
    }
    if (action !== 'devtools') {
      setAnnotating(false);
    }
    if (nativeSupported) {
      void browserTabAction({ tabId, action }).catch(() => undefined);
      if (action !== 'devtools') {
        setNavigationVersion((v) => v + 1);
      }
    } else if (action === 'reload') {
      setReloadNonce((prev) => prev + 1);
    }
  };

  const handleToggleAnnotate = () => {
    if (!currentUrl) {
      return;
    }
    setAnnotating((prev) => !prev);
  };

  const handleAttachAnnotation = (payload: BrowserAnnotationPayload) => {
    onAttachAnnotation?.(payload);
    setAnnotating(false);
  };

  const renderFreezeLayer = () =>
    freezeFrameDataUrl ? (
      <img
        src={freezeFrameDataUrl}
        alt=""
        data-testid="browser-freeze-frame"
        data-browser-occlusion-snapshot="true"
        className="pointer-events-none absolute inset-0 z-10 h-full w-full select-none object-contain object-top"
      />
    ) : (
      <div
        data-testid="browser-freeze-frame-placeholder"
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 z-10 ${
          nativeSupported
            ? 'bg-[var(--surface-panel,var(--surface-workbench))] animate-pulse'
            : 'bg-[var(--surface-panel,var(--surface-workbench))]/35'
        }`}
      />
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-workbench)]">
      <BrowserToolbar
        locale={locale}
        urlInput={urlInput}
        currentUrl={currentUrl}
        nativeSupported={nativeSupported}
        annotating={annotating}
        onUrlInputChange={setUrlInput}
        onSubmitUrl={() => handleNavigate(urlInput)}
        onNavAction={handleNavAction}
        onToggleAnnotate={handleToggleAnnotate}
        onOpenExternal={() => {
          if (currentUrl) {
            void openExternalUrl(currentUrl).catch(() => undefined);
          }
        }}
      />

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
            {LOCALHOST_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => handleNavigate(preset)}
                className="rounded-lg bg-[var(--surface-field)] px-2.5 py-1 font-mono text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                {preset.replace(/^http:\/\//, '')}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div
          ref={slotRef}
          data-testid="browser-viewport"
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-panel,var(--surface-workbench))]"
        >
          {!nativeSupported && (
            <iframe
              key={`${currentUrl}-${reloadNonce}`}
              src={currentUrl}
              title={m.rightPanel.tabs.browser}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              className={`min-h-0 flex-1 w-full border-0 bg-[var(--surface-canvas)] ${
                overlayActive ? 'pointer-events-none' : ''
              }`}
            />
          )}

          {annotating ? (
            <div className="absolute inset-0 z-20">
              <BrowserAnnotationOverlay
                locale={locale}
                url={currentUrl}
                snapshotDataUrl={freezeFrameDataUrl}
                capturing={capturingFreezeFrame}
                onCancel={() => setAnnotating(false)}
                onAttach={handleAttachAnnotation}
              />
            </div>
          ) : overlayActive ? (
            renderFreezeLayer()
          ) : null}
        </div>
      )}
    </div>
  );
}
