import { ClockCounterClockwise, X } from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../../i18n';
import type { DiffUndoToastState } from '../../state/slices/types';
import { pathBasename } from './workbench-utils';

export interface DiffUndoToastProps {
  locale: EffectiveLocale;
  toast: DiffUndoToastState;
  undoing?: boolean;
  onUndo: () => void;
  onDismiss: () => void;
}

export function DiffUndoToast({
  locale,
  toast,
  undoing = false,
  onUndo,
  onDismiss
}: DiffUndoToastProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const fileLabel = pathBasename(toast.filePath);

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="diff-undo-toast"
      data-file-path={toast.filePath}
      className="pointer-events-auto absolute bottom-3 right-3 z-20 flex max-w-[340px] items-center gap-2.5 rounded-xl border border-[var(--edge-subtle)] bg-[var(--surface-elevated)] px-3 py-2 text-[12px] text-[var(--ink-primary)] shadow-md"
    >
      <ClockCounterClockwise
        size={14}
        weight="regular"
        className="shrink-0 text-[var(--accent-ink)]"
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1 truncate" title={toast.filePath}>
        {zh ? `已回滚 ${fileLabel}` : `Reverted ${fileLabel}`}
      </span>
      <button
        type="button"
        data-action="undo-diff-revert"
        disabled={undoing}
        onClick={onUndo}
        className="shrink-0 rounded-md px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] disabled:opacity-45 transition-colors cursor-pointer"
      >
        {zh ? '撤销' : m.rightPanel.diff.undoRevert}
      </button>
      <button
        type="button"
        data-action="dismiss-diff-undo"
        aria-label={m.common.close}
        onClick={onDismiss}
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
      >
        <X size={11} weight="bold" aria-hidden="true" />
      </button>
    </div>
  );
}
