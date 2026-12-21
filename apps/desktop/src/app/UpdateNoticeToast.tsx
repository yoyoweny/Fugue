import { ArrowCircleUp, CheckCircle, WarningCircle, X } from '@phosphor-icons/react';
import type { Messages } from '../i18n';
import type { AppUpdateNotice } from '../state/workbench-store';

export interface UpdateNoticeToastProps {
  notice: AppUpdateNotice | null;
  currentVersion: string | undefined;
  m: Messages;
  onHoverChange: (hovered: boolean) => void;
  onDismiss: () => void;
  onRetry: () => void;
  onOpenManualDownload?: () => void;
}

/**
 * Non-modal floating top-right toast shown ONLY for explicit manual-menu check results.
 * Background silent update checks never populate `updateNotice` or force navigation to Settings.
 */
export function UpdateNoticeToast({
  notice,
  currentVersion,
  m,
  onHoverChange,
  onDismiss,
  onRetry,
  onOpenManualDownload
}: UpdateNoticeToastProps) {
  if (!notice) {
    return null;
  }

  return (
    <div
      role={notice.kind === 'error' ? 'alert' : 'status'}
      aria-live="polite"
      data-update-toast={notice.kind}
      onMouseEnter={() => onHoverChange(true)}
      onMouseLeave={() => onHoverChange(false)}
      className="fg-popover-menu fixed top-[52px] right-4 z-40 flex max-w-[340px] items-center gap-2.5 px-3.5 py-2.5 ring-1 ring-inset ring-[var(--edge-subtle)]"
    >
      {notice.kind === 'up-to-date' ? (
        <>
          <CheckCircle
            size={16}
            weight="fill"
            className="shrink-0 text-[var(--tone-emerald)]"
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 text-[12.5px] font-medium text-[var(--ink-primary)]">
            {m.updater.upToDateToast(notice.version || currentVersion || undefined)}
          </span>
          <button
            type="button"
            onClick={onDismiss}
            className="shrink-0 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            {m.updater.toastOk}
          </button>
        </>
      ) : notice.kind === 'manual-update' ? (
        <>
          <ArrowCircleUp
            size={16}
            weight="fill"
            className="shrink-0 text-[var(--accent-ink)]"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <p className="text-[12.5px] font-medium text-[var(--ink-primary)]">
              {m.updater.available(notice.version || '')}
            </p>
            <p className="mt-0.5 line-clamp-2 text-[11.5px] text-[var(--ink-muted)]">
              {m.updater.manualInstallHint}
            </p>
          </div>
          {onOpenManualDownload && (
            <button
              type="button"
              onClick={onOpenManualDownload}
              className="shrink-0 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
            >
              {m.updater.downloadFromGithub}
            </button>
          )}
          <button
            type="button"
            aria-label={m.common.close}
            onClick={onDismiss}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <X size={13} weight="bold" aria-hidden="true" />
          </button>
        </>
      ) : (
        <>
          <WarningCircle
            size={16}
            weight="fill"
            className="shrink-0 text-[var(--tone-rose)]"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <p className="text-[12.5px] font-medium text-[var(--ink-primary)]">
              {m.updater.checkFailedToast}
            </p>
            {notice.message && (
              <p className="mt-0.5 line-clamp-2 text-[11.5px] text-[var(--ink-muted)]">
                {notice.message}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onRetry}
            className="shrink-0 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
          >
            {m.updater.toastRetry}
          </button>
          <button
            type="button"
            aria-label={m.common.close}
            onClick={onDismiss}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <X size={13} weight="bold" aria-hidden="true" />
          </button>
        </>
      )}
    </div>
  );
}
