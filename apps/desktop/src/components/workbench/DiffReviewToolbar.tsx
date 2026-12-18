import {
  ArrowClockwise,
  ArrowUUpLeft,
  Check,
  GitBranch,
  SidebarSimple,
  X
} from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../../i18n';
import type { ParsedDiffFileEntry } from './useDiffReviewState';

export interface DiffReviewToolbarProps {
  locale: EffectiveLocale;
  branch?: string;
  isGitRepo?: boolean;
  entries: readonly ParsedDiffFileEntry[];
  selectedFileFilter: string;
  diffTotals: { additions: number; deletions: number };
  diffLoading: boolean;
  diffTreeOpen: boolean;
  hasCommitSupport: boolean;
  commitBarOpen: boolean;
  confirmRevertAll: boolean;
  revertingAll: boolean;
  onSelectFileFilter: (value: string) => void;
  onKeepAllHunks: () => void;
  onRequestRevertAll: () => void;
  onCancelRevertAll: () => void;
  onConfirmRevertAll: () => void;
  onToggleCommitBar: () => void;
  onRefreshDiff: () => void;
  onToggleDiffTree: () => void;
}

export function DiffReviewToolbar({
  locale,
  branch,
  isGitRepo,
  entries,
  selectedFileFilter,
  diffTotals,
  diffLoading,
  diffTreeOpen,
  hasCommitSupport,
  commitBarOpen,
  confirmRevertAll,
  revertingAll,
  onSelectFileFilter,
  onKeepAllHunks,
  onRequestRevertAll,
  onCancelRevertAll,
  onConfirmRevertAll,
  onToggleCommitBar,
  onRefreshDiff,
  onToggleDiffTree
}: DiffReviewToolbarProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  return (
    <div className="flex h-[40px] shrink-0 items-center justify-between gap-2 border-b border-[var(--edge-whisper)] px-3">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {entries.length > 0 ? (
          <select
            data-testid="diff-file-selector"
            aria-label={zh ? '变更文件切换' : 'Switch changed file'}
            value={selectedFileFilter}
            onChange={(e) => onSelectFileFilter(e.target.value)}
            className="h-7 min-w-0 max-w-[200px] truncate rounded-lg bg-[var(--surface-field)] px-2 text-[12px] text-[var(--ink-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-focus-ring)] cursor-pointer"
          >
            <option value="__all__">
              {zh ? `全部文件 (${entries.length})` : `All files (${entries.length})`}
            </option>
            {entries.map(({ file }) => (
              <option key={file.path} value={file.path}>
                {file.path} (+{file.additions} -{file.deletions})
              </option>
            ))}
          </select>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--ink-muted)]">
            <GitBranch size={12} weight="regular" aria-hidden="true" />
            <span>{branch || m.rightPanel.diff.branchLabel}</span>
          </span>
        )}

        <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[11.5px] tabular-nums">
          <span className="text-[var(--tone-emerald)]">+{diffTotals.additions}</span>
          <span className="text-[var(--tone-rose)]">-{diffTotals.deletions}</span>
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {entries.length > 0 && (
          <>
            <button
              type="button"
              data-action="keep-all-hunks"
              onClick={onKeepAllHunks}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--tone-emerald-soft)] hover:text-[var(--tone-emerald)] transition-colors cursor-pointer"
            >
              <Check size={12} weight="bold" aria-hidden="true" />
              <span>{m.rightPanel.diff.keepAllHunks}</span>
            </button>

            {confirmRevertAll ? (
              <span className="inline-flex items-center gap-1">
                <button
                  type="button"
                  data-action="confirm-revert-all"
                  disabled={revertingAll}
                  onClick={onConfirmRevertAll}
                  className="h-7 rounded-md bg-[var(--tone-rose-soft)] px-2 text-[11.5px] font-medium text-[var(--tone-rose)] disabled:opacity-45 cursor-pointer"
                >
                  {zh ? '确认回滚?' : 'Revert all?'}
                </button>
                <button
                  type="button"
                  aria-label={m.common.cancel}
                  onClick={onCancelRevertAll}
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] cursor-pointer"
                >
                  <X size={11} weight="bold" aria-hidden="true" />
                </button>
              </span>
            ) : (
              <button
                type="button"
                data-action="revert-all-hunks"
                onClick={onRequestRevertAll}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] transition-colors cursor-pointer"
              >
                <ArrowUUpLeft size={12} weight="regular" aria-hidden="true" />
                <span>{m.rightPanel.diff.revertAllHunks}</span>
              </button>
            )}

            {isGitRepo && hasCommitSupport && (
              <button
                type="button"
                data-testid="diff-commit-toggle-btn"
                aria-expanded={commitBarOpen}
                onClick={onToggleCommitBar}
                className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-colors cursor-pointer ${
                  commitBarOpen
                    ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <GitBranch size={12} weight="regular" aria-hidden="true" />
                <span>{zh ? '提交' : 'Commit'}</span>
              </button>
            )}
          </>
        )}

        <button
          type="button"
          aria-label={m.rightPanel.refresh}
          title={m.rightPanel.refresh}
          disabled={diffLoading}
          onClick={onRefreshDiff}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-50 transition-colors cursor-pointer"
        >
          <ArrowClockwise
            size={13}
            weight="regular"
            className={diffLoading ? 'animate-spin' : ''}
            aria-hidden="true"
          />
        </button>

        {entries.length > 0 && (
          <button
            type="button"
            aria-pressed={diffTreeOpen}
            aria-label={m.rightPanel.diff.toggleFilesPane}
            title={m.rightPanel.diff.toggleFilesPane}
            onClick={onToggleDiffTree}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors cursor-pointer ${
              diffTreeOpen
                ? 'bg-[var(--surface-active)] text-[var(--ink-primary)]'
                : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <SidebarSimple size={14} weight="regular" className="-scale-x-100" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
