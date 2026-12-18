import { WarningCircle } from '@phosphor-icons/react';
import type { Messages } from '../../i18n';
import { DialogShell } from '../ui/DialogShell';
import type { DirtyDeleteModalState } from './types';

export interface DirtyWorktreeDeleteModalProps {
  modal: DirtyDeleteModalState | null;
  deletingAgentId: string | null;
  error: string | null;
  m: Messages;
  onDismiss: () => void;
  onResolve: (action: 'keep' | 'discard') => void;
}

export function DirtyWorktreeDeleteModal({
  modal,
  deletingAgentId,
  error,
  m,
  onDismiss,
  onResolve
}: DirtyWorktreeDeleteModalProps) {
  return (
    <DialogShell
      open={Boolean(modal)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !deletingAgentId) {
          onDismiss();
        }
      }}
      title={m.sidebar.dirtyWorktreeDeleteTitle}
      description={
        modal
          ? m.sidebar.dirtyWorktreeDeleteDesc(
              modal.safety.branchName ?? modal.agent.worktreeBranch
            )
          : undefined
      }
      closeLabel={m.common.close}
      size="sm"
    >
      {modal && (() => {
        const { safety } = modal;
        const previewPaths = [...safety.dirtyFiles, ...safety.untrackedFiles];
        const shownPaths = previewPaths.slice(0, 8);
        const remainingCount = previewPaths.length - shownPaths.length;
        const busy = deletingAgentId === modal.agent.agentId;
        return (
          <div onKeyDown={(e) => e.stopPropagation()} className="flex flex-col gap-4 px-6 pb-5">
            <div className="flex items-start gap-2.5 rounded-lg bg-[var(--tone-amber-soft)] px-3 py-2.5 text-[12.5px] leading-relaxed text-[var(--tone-amber)]">
              <WarningCircle size={18} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                {safety.uninspectable
                  ? m.sidebar.dirtyWorktreeUninspectable
                  : m.sidebar.dirtyWorktreeFilesSummary(
                      safety.dirtyFiles.length,
                      safety.untrackedFiles.length,
                      safety.unmergedCommitCount
                    )}
              </span>
            </div>

            {(shownPaths.length > 0 || safety.worktreePath) && (
              <div className="flex flex-col gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-2.5 font-mono text-[11.5px] text-[var(--ink-secondary)]">
                {safety.worktreePath && (
                  <div className="truncate text-[11px] text-[var(--ink-muted)]" title={safety.worktreePath}>
                    {safety.worktreePath}
                  </div>
                )}
                {shownPaths.map((filePath) => (
                  <div key={filePath} className="truncate">
                    {filePath}
                  </div>
                ))}
                {remainingCount > 0 && (
                  <div className="text-[11px] text-[var(--ink-muted)]">+{remainingCount}</div>
                )}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-lg bg-[var(--tone-rose-soft)] px-3 py-2 text-[12px] text-[var(--tone-rose)]"
              >
                {error}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={onDismiss}
                className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
              >
                {m.common.cancel}
              </button>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  data-testid="dirty-worktree-keep-btn"
                  onClick={() => onResolve('keep')}
                  className="rounded-lg bg-[var(--surface-active)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:brightness-105 disabled:opacity-45 transition cursor-pointer"
                >
                  {m.sidebar.keepWorktreeDeleteChat}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  data-testid="dirty-worktree-discard-btn"
                  onClick={() => onResolve('discard')}
                  className="rounded-lg bg-[var(--tone-rose-soft)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--tone-rose)] hover:brightness-105 disabled:opacity-45 transition cursor-pointer"
                >
                  {m.sidebar.discardWorktreeDeleteChat}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </DialogShell>
  );
}
