import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowClockwise, Check, Code, Copy, Eye } from '@phosphor-icons/react';
import type { EffectiveLocale } from '../i18n';
import type { ArtifactPreviewLanguage } from '../state/demo-data';
import { ArtifactCodeView } from './artifact/ArtifactCodeView';
import { ArtifactTweakBar } from './artifact/ArtifactTweakBar';
import { buildArtifactSrcDoc, isDarkThemeActive } from './artifact/sandbox-html';

export interface ArtifactPreviewPaneProps {
  locale: EffectiveLocale;
  title: string;
  lang: ArtifactPreviewLanguage;
  code: string;
  onRequestTweak?: (instruction: string) => void;
  initialViewMode?: 'preview' | 'code';
}

export function ArtifactPreviewPane({
  locale,
  title,
  lang,
  code,
  onRequestTweak,
  initialViewMode = 'preview'
}: ArtifactPreviewPaneProps) {
  const zh = locale === 'zh-CN';
  const [viewMode, setViewMode] = useState<'preview' | 'code'>(initialViewMode);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [copied, setCopied] = useState(false);
  const [darkMode, setDarkMode] = useState(() => isDarkThemeActive());
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const syncTheme = () => setDarkMode(isDarkThemeActive());
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    });
    const mq =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    mq?.addEventListener?.('change', syncTheme);
    return () => {
      observer.disconnect();
      mq?.removeEventListener?.('change', syncTheme);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const srcDoc = useMemo(
    () => buildArtifactSrcDoc(lang, code, darkMode),
    [lang, code, darkMode]
  );

  const formatBadge = lang === 'html' ? 'HTML' : lang === 'svg' ? 'SVG' : 'Mermaid';

  const handleCopy = () => {
    if (!navigator.clipboard?.writeText) {
      return;
    }
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current !== null) {
          clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null;
          setCopied(false);
        }, 1600);
      })
      .catch(() => undefined);
  };

  return (
    <div
      data-testid="artifact-preview-pane"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-workbench)]"
    >
      {/* Flat 34px Hairline Toolbar */}
      <div className="flex h-[34px] shrink-0 items-center justify-between gap-2 border-b border-[var(--edge-whisper)] px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]"
            title={title}
          >
            {title}
          </span>
          <span className="shrink-0 rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--ink-muted)]">
            {formatBadge}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div
            role="radiogroup"
            aria-label={zh ? '视图模式' : 'View mode'}
            className="inline-flex items-center gap-0.5 rounded-md bg-[var(--surface-field)] p-0.5"
          >
            <button
              type="button"
              role="radio"
              aria-checked={viewMode === 'preview'}
              onClick={() => setViewMode('preview')}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11.5px] font-medium transition-colors cursor-pointer ${
                viewMode === 'preview'
                  ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <Eye size={12} weight="regular" aria-hidden="true" />
              <span>{zh ? '预览' : 'Preview'}</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={viewMode === 'code'}
              onClick={() => setViewMode('code')}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11.5px] font-medium transition-colors cursor-pointer ${
                viewMode === 'code'
                  ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                  : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
            >
              <Code size={12} weight="regular" aria-hidden="true" />
              <span>{zh ? '源码' : 'Code'}</span>
            </button>
          </div>

          {viewMode === 'preview' && (
            <button
              type="button"
              aria-label={zh ? '刷新预览' : 'Reload preview'}
              title={zh ? '刷新预览' : 'Reload preview'}
              onClick={() => setReloadNonce((n) => n + 1)}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            aria-label={copied ? (zh ? '已复制' : 'Copied') : zh ? '复制源码' : 'Copy source'}
            title={copied ? (zh ? '已复制' : 'Copied') : zh ? '复制源码' : 'Copy source'}
            onClick={handleCopy}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            {copied ? (
              <Check
                size={13}
                weight="bold"
                className="text-[var(--tone-emerald)]"
                aria-hidden="true"
              />
            ) : (
              <Copy size={13} weight="regular" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Full-Bleed Preview Canvas or Syntax-Highlighted Source */}
      <div className="min-h-0 flex-1 overflow-hidden bg-[var(--surface-canvas)]">
        {viewMode === 'preview' ? (
          <iframe
            key={`${lang}-${reloadNonce}-${darkMode ? 'dark' : 'light'}`}
            sandbox="allow-scripts"
            srcDoc={srcDoc}
            title={title}
            className="h-full w-full border-0 bg-[var(--surface-canvas)]"
          />
        ) : (
          <ArtifactCodeView lang={lang} code={code} />
        )}
      </div>

      {/* Flat 1-Line Bottom Tweak Bar */}
      {onRequestTweak && <ArtifactTweakBar locale={locale} onRequestTweak={onRequestTweak} />}
    </div>
  );
}
