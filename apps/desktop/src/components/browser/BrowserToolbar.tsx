import {
  ArrowClockwise,
  ArrowLeft,
  ArrowRight,
  ArrowSquareOut,
  Code,
  Crop
} from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../../i18n';

export type BrowserNavAction = 'back' | 'forward' | 'reload' | 'devtools';

export interface BrowserToolbarProps {
  locale: EffectiveLocale;
  urlInput: string;
  currentUrl: string | null;
  nativeSupported: boolean;
  annotating: boolean;
  onUrlInputChange: (nextValue: string) => void;
  onSubmitUrl: () => void;
  onNavAction: (action: BrowserNavAction) => void;
  onToggleAnnotate: () => void;
  onOpenExternal: () => void;
}

const ICON_BTN_CLASS =
  'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-30 transition-colors cursor-pointer';

export function BrowserToolbar({
  locale,
  urlInput,
  currentUrl,
  nativeSupported,
  annotating,
  onUrlInputChange,
  onSubmitUrl,
  onNavAction,
  onToggleAnnotate,
  onOpenExternal
}: BrowserToolbarProps) {
  const m = getMessages(locale);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmitUrl();
      }}
      data-testid="browser-toolbar"
      className="flex h-[40px] shrink-0 items-center gap-1 border-b border-[var(--edge-whisper)] bg-[var(--surface-workbench)] px-2.5"
    >
      <button
        type="button"
        disabled={!currentUrl || !nativeSupported}
        aria-label={m.rightPanel.browser.back}
        title={m.rightPanel.browser.back}
        onClick={() => onNavAction('back')}
        className={ICON_BTN_CLASS}
      >
        <ArrowLeft size={14} weight="regular" aria-hidden="true" />
      </button>

      <button
        type="button"
        disabled={!currentUrl || !nativeSupported}
        aria-label={m.rightPanel.browser.forward}
        title={m.rightPanel.browser.forward}
        onClick={() => onNavAction('forward')}
        className={ICON_BTN_CLASS}
      >
        <ArrowRight size={14} weight="regular" aria-hidden="true" />
      </button>

      <button
        type="button"
        disabled={!currentUrl}
        aria-label={m.rightPanel.browser.reload}
        title={m.rightPanel.browser.reload}
        onClick={() => onNavAction('reload')}
        className={ICON_BTN_CLASS}
      >
        <ArrowClockwise size={14} weight="regular" aria-hidden="true" />
      </button>

      <input
        type="text"
        value={urlInput}
        onChange={(e) => onUrlInputChange(e.target.value)}
        placeholder={m.rightPanel.browser.urlPlaceholder}
        aria-label={m.rightPanel.browser.urlPlaceholder}
        className="mx-1 h-7 min-w-0 flex-1 rounded-full bg-[var(--surface-field)] px-3 font-mono text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--edge-subtle)]"
      />

      <button
        type="button"
        disabled={!currentUrl}
        data-testid="browser-annotate-btn"
        aria-pressed={annotating}
        aria-label={m.rightPanel.browser.annotateRegion}
        title={m.rightPanel.browser.annotateRegionHint}
        onClick={onToggleAnnotate}
        className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[12px] font-medium transition-colors disabled:opacity-30 cursor-pointer ${
          annotating
            ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
            : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
        }`}
      >
        <Crop size={14} weight="regular" aria-hidden="true" />
        <span className="whitespace-nowrap">{m.rightPanel.browser.annotateRegion}</span>
      </button>

      {nativeSupported && (
        <button
          type="button"
          disabled={!currentUrl}
          aria-label={m.rightPanel.browser.devtools}
          title={m.rightPanel.browser.devtools}
          onClick={() => onNavAction('devtools')}
          className={ICON_BTN_CLASS}
        >
          <Code size={14} weight="regular" aria-hidden="true" />
        </button>
      )}

      <button
        type="button"
        disabled={!currentUrl}
        aria-label={m.rightPanel.browser.openExternal}
        title={m.rightPanel.browser.openExternal}
        onClick={onOpenExternal}
        className={ICON_BTN_CLASS}
      >
        <ArrowSquareOut size={14} weight="regular" aria-hidden="true" />
      </button>
    </form>
  );
}
