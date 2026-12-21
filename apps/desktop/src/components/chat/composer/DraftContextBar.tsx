import { useMemo } from 'react';
import { ArrowUUpLeft, GitBranch, Sparkle, WarningCircle, X } from '@phosphor-icons/react';
import type {
  ProjectInspectGitRpcResult,
  ProjectWorkspace,
  WorkspaceIsolationMode
} from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../../i18n';
import type { NewChatDraftState } from '../../../state/workbench-store';
import { SelectMenu, type SelectMenuOption } from '../../ui/SelectMenu';

const ADD_PROJECT_SENTINEL = '__fugue_add_project__';

export interface DraftContextBarProps {
  locale: EffectiveLocale;
  m: Messages;
  isDraftMode: boolean;
  newChatDraft: NewChatDraftState | null;
  hasAnyActiveModel: boolean;
  projects: readonly ProjectWorkspace[];
  draftProjectGit?: ProjectInspectGitRpcResult;
  draftProjectGitLoading: boolean;
  previousDraft?: string;
  onRestorePreviousDraft?: () => void;
  onDismissPreviousDraft?: () => void;
  engineSwitchNotice?: string | null;
  summaryHandoffNotice?: { id: string; text: string } | null;
  onDismissSummaryHandoffNotice?: (id: string) => void;
  showProjectionHint: boolean;
  dimmed?: boolean;
  submitError: string | null;
  onDraftProjectChange?: (projectId: string | null) => void;
  onDraftAddProject?: () => void;
  onDraftBranchChange?: (branch: string | null) => void;
  onDraftIsolationChange?: (mode: WorkspaceIsolationMode) => void;
}

export function DraftContextBar({
  locale,
  m,
  isDraftMode,
  newChatDraft,
  hasAnyActiveModel,
  projects,
  draftProjectGit,
  draftProjectGitLoading,
  previousDraft,
  onRestorePreviousDraft,
  onDismissPreviousDraft,
  engineSwitchNotice,
  summaryHandoffNotice,
  onDismissSummaryHandoffNotice,
  showProjectionHint,
  dimmed = false,
  submitError,
  onDraftProjectChange,
  onDraftAddProject,
  onDraftBranchChange,
  onDraftIsolationChange
}: DraftContextBarProps) {
  const draftBranches = draftProjectGit?.isGitRepo ? draftProjectGit.branches : [];
  const canUseDraftWorktree = Boolean(
    draftProjectGit?.isGitRepo && draftProjectGit.worktreeSupported !== false
  );

  const draftProjectOptions = useMemo<SelectMenuOption<string>[]>(() => {
    const colon = locale === 'zh-CN' ? '：' : ': ';
    return [
      { value: '', label: `${m.composer.projectLabel}${colon}${m.composer.noProjectOption}` },
      ...projects.map((proj) => ({ value: proj.projectId, label: proj.name })),
      { value: ADD_PROJECT_SENTINEL, label: m.composer.addProjectOption }
    ];
  }, [locale, m.composer.addProjectOption, m.composer.noProjectOption, m.composer.projectLabel, projects]);

  const draftBranchOptions = useMemo<SelectMenuOption<string>[]>(
    () => draftBranches.map((branch) => ({ value: branch, label: branch })),
    [draftBranches]
  );

  const isWorktreeActive = newChatDraft?.isolationMode === 'git_worktree';

  return (
    <>
      {!isDraftMode && previousDraft && previousDraft.trim().length > 0 && (
        <div
          role="status"
          data-testid="rewind-draft-recovery"
          className="mb-2 flex items-center justify-between gap-2 px-1 text-[12px] text-[var(--ink-muted)]"
        >
          <div className="flex min-w-0 items-center gap-2">
            <ArrowUUpLeft size={12.5} weight="regular" className="shrink-0" aria-hidden="true" />
            <span className="truncate">
              {locale === 'zh-CN' ? '已暂存之前的未发送草稿' : 'Previous unsent draft saved'}
            </span>
            {onRestorePreviousDraft && (
              <button
                type="button"
                onClick={onRestorePreviousDraft}
                className="shrink-0 font-medium text-[var(--accent-ink)] hover:underline cursor-pointer"
              >
                {m.composer.restorePreviousDraft}
              </button>
            )}
          </div>
          {onDismissPreviousDraft && (
            <button
              type="button"
              aria-label={m.composer.dismissPreviousDraft}
              onClick={onDismissPreviousDraft}
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <X size={11} weight="bold" aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {isDraftMode && newChatDraft && hasAnyActiveModel && (
        <div
          role="region"
          aria-label={m.composer.projectLabel}
          className="mb-2 flex flex-wrap items-center gap-1.5 px-1"
        >
          <div className="max-w-[240px]">
            <SelectMenu
              compact
              variant="ghost"
              ariaLabel={m.composer.projectLabel}
              value={newChatDraft.projectId ?? ''}
              options={draftProjectOptions}
              onChange={(val) => {
                if (val === ADD_PROJECT_SENTINEL) {
                  onDraftAddProject?.();
                  return;
                }
                onDraftProjectChange?.(val || null);
              }}
            />
          </div>

          {newChatDraft.projectId && draftProjectGitLoading && (
            <span className="px-2 py-1 text-[11.5px] text-[var(--ink-muted)]">
              {m.composer.checkingGit}
            </span>
          )}

          {newChatDraft.projectId && !draftProjectGitLoading && draftProjectGit?.isGitRepo && draftBranches.length > 0 && (
            <div className="max-w-[220px]">
              <SelectMenu
                compact
                variant="ghost"
                leadingIcon={<GitBranch size={13} weight="regular" aria-hidden="true" />}
                ariaLabel={m.composer.branchLabel}
                value={newChatDraft.baseBranch ?? draftBranches[0] ?? ''}
                options={draftBranchOptions}
                onChange={(val) => onDraftBranchChange?.(val || null)}
                footerAction={
                  canUseDraftWorktree && onDraftIsolationChange
                    ? {
                        label: isWorktreeActive
                          ? `${m.composer.worktreeActive}`
                          : m.composer.worktreeToggle,
                        icon: <GitBranch size={13} weight="regular" aria-hidden="true" />,
                        onClick: () =>
                          onDraftIsolationChange(isWorktreeActive ? 'shared_tree' : 'git_worktree')
                      }
                    : undefined
                }
              />
            </div>
          )}
        </div>
      )}

      {engineSwitchNotice && hasAnyActiveModel && (
        <div
          role="status"
          aria-live="polite"
          data-testid="engine-handoff-strip"
          className="mb-2 flex items-center gap-2 px-1 text-[11.5px] text-[var(--ink-secondary)] transition-opacity"
        >
          <span
            aria-hidden="true"
            className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--tone-emerald)]"
          />
          <span className="truncate">{engineSwitchNotice}</span>
        </div>
      )}

      {summaryHandoffNotice && !isDraftMode && hasAnyActiveModel && (
        <div
          role="status"
          data-testid="summary-handoff-strip"
          data-dimmed={dimmed ? 'true' : 'false'}
          className={`mb-2 flex items-center justify-between gap-2 rounded-[14px] bg-[var(--surface-rail)] px-3.5 py-1.5 text-[12px] text-[var(--ink-secondary)] ring-1 ring-inset ring-[var(--edge-whisper)] transition-opacity duration-200 ${
            dimmed ? 'opacity-20' : 'opacity-100'
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Sparkle size={13} weight="regular" className="shrink-0 text-[var(--accent-ink)]" aria-hidden="true" />
            <span className="truncate">{summaryHandoffNotice.text}</span>
          </div>
          {onDismissSummaryHandoffNotice && (
            <button
              type="button"
              data-testid="dismiss-summary-handoff-btn"
              aria-label={m.common.close}
              onClick={() => onDismissSummaryHandoffNotice(summaryHandoffNotice.id)}
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <X size={11} weight="bold" aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {!summaryHandoffNotice && showProjectionHint && !isDraftMode && hasAnyActiveModel && (
        <div
          role="status"
          className={`mb-2 flex items-center gap-2 rounded-[14px] bg-[var(--surface-rail)] px-3.5 py-1.5 text-[12px] text-[var(--ink-secondary)] ring-1 ring-inset ring-[var(--edge-whisper)] transition-opacity duration-200 ${
            dimmed ? 'opacity-20' : 'opacity-100'
          }`}
        >
          <Sparkle size={13} weight="regular" className="shrink-0 text-[var(--accent-ink)]" aria-hidden="true" />
          <span>{m.composer.projectionHint}</span>
        </div>
      )}

      {submitError && (
        <div
          role="alert"
          className="mb-2 flex items-center gap-2 rounded-xl bg-[var(--tone-rose-soft)] px-3 py-2 text-[12px] text-[var(--tone-rose)]"
        >
          <WarningCircle size={14} weight="fill" className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">{submitError}</span>
        </div>
      )}
    </>
  );
}
