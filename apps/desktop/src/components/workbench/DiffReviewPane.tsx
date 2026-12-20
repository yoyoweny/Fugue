import { useMemo, useRef, useState } from 'react';
import { ArrowClockwise, CheckCircle, CircleNotch, GitBranch, X } from '@phosphor-icons/react';
import type {
  WorkspaceGitCommitRpcResult,
  WorkspaceGitDiffRpcResult,
  WorkspaceGitGenerateCommitMessageRpcResult,
  WorkspaceRevertDiffHunkInput,
  WorkspaceRevertDiffHunkRpcResult
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { ownRecordGet, withOwnRecordValue } from '../../state/helpers/preferences-storage';
import type { DiffUndoToastState } from '../../state/slices/types';
import { DiffChangedFilesSidebar } from './DiffChangedFilesSidebar';
import { DiffFileSection } from './DiffFileSection';
import { DiffGitCommitBar } from './DiffGitCommitBar';
import { DiffInlineCommentBar } from './DiffInlineCommentBar';
import { DiffReviewToolbar } from './DiffReviewToolbar';
import { DiffUndoToast } from './DiffUndoToast';
import { useDiffReviewState } from './useDiffReviewState';
import { computeDiffTotals } from './workbench-utils';

export interface DiffReviewPaneProps {
  locale: EffectiveLocale;
  agentId: string;
  width: number;
  gitDiff?: WorkspaceGitDiffRpcResult;
  diffLoading: boolean;
  diffUndoToast?: DiffUndoToastState | null;
  onRefreshDiff: () => void | Promise<void>;
  onRevertDiffHunk?: (
    filePath: string,
    hunk: WorkspaceRevertDiffHunkInput
  ) => Promise<WorkspaceRevertDiffHunkRpcResult>;
  onUndoLastDiffRevert?: () => Promise<WorkspaceRevertDiffHunkRpcResult | null>;
  onDismissDiffUndoToast?: () => void;
  onDiscardGitFile?: (filePath: string) => Promise<void>;
  onCommitGitChanges?: (
    message: string,
    paths?: string[]
  ) => Promise<WorkspaceGitCommitRpcResult | void>;
  onGenerateCommitMessage?: (
    paths?: string[]
  ) => Promise<WorkspaceGitGenerateCommitMessageRpcResult | string | void>;
  onSendDiffCommentsToAgent?: (formattedPrompt: string) => void | Promise<void>;
  onInsertToMain: (text: string) => void;
}

export function DiffReviewPane(props: DiffReviewPaneProps) {
  const { locale, width, gitDiff, diffLoading, onRefreshDiff } = props;
  const m = getMessages(locale);

  const [diffTreeUserPref, setDiffTreeUserPref] = useState<boolean | null>(null);
  const diffSectionRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());

  const state = useDiffReviewState(props);
  const diffTotals = useMemo(() => computeDiffTotals(gitDiff), [gitDiff]);
  const diffTreeOpen = diffTreeUserPref !== null ? diffTreeUserPref : width >= 620;
  const hasCommitSupport = Boolean(props.onCommitGitChanges || props.onGenerateCommitMessage);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <DiffReviewToolbar
        locale={locale}
        branch={gitDiff?.branch}
        isGitRepo={gitDiff?.isGitRepo}
        entries={state.parsedEntries}
        selectedFileFilter={state.selectedFileFilter}
        diffTotals={diffTotals}
        diffLoading={diffLoading}
        diffTreeOpen={diffTreeOpen}
        hasCommitSupport={hasCommitSupport}
        commitBarOpen={state.commitBarOpen}
        confirmRevertAll={state.confirmRevertAll}
        revertingAll={state.revertingAll}
        onSelectFileFilter={state.setSelectedFileFilter}
        onKeepAllHunks={state.handleKeepAllHunks}
        onRequestRevertAll={() => state.setConfirmRevertAll(true)}
        onCancelRevertAll={() => state.setConfirmRevertAll(false)}
        onConfirmRevertAll={() => void state.handleRevertAllConfirm()}
        onToggleCommitBar={() => state.setCommitBarOpen((prev) => !prev)}
        onRefreshDiff={() => void onRefreshDiff()}
        onToggleDiffTree={() => setDiffTreeUserPref(!diffTreeOpen)}
      />

      {state.commitBarOpen && gitDiff?.isGitRepo && state.parsedEntries.length > 0 && hasCommitSupport && (
        <DiffGitCommitBar
          locale={locale}
          commitMessage={state.commitMessage}
          committingGit={state.committingGit}
          generatingCommitMsg={state.generatingCommitMsg}
          canGenerateMessage={Boolean(props.onGenerateCommitMessage)}
          canCommit={Boolean(props.onCommitGitChanges)}
          onChangeCommitMessage={state.setCommitMessage}
          onGenerateCommitMessage={() => void state.handleGenerateCommitMessageClick()}
          onSubmitCommit={() => void state.handleCommitGitClick()}
        />
      )}

      {state.gitFeedback && (
        <div
          role={state.gitFeedback.tone === 'err' ? 'alert' : 'status'}
          className={`flex shrink-0 items-center justify-between gap-2 border-b border-[var(--edge-whisper)] px-3 py-1.5 text-[11.5px] ${
            state.gitFeedback.tone === 'err'
              ? 'bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]'
              : 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]'
          }`}
        >
          <span className="truncate">{state.gitFeedback.text}</span>
          <button
            type="button"
            aria-label={m.common.close}
            onClick={() => state.setGitFeedback(null)}
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded opacity-75 hover:opacity-100 cursor-pointer"
          >
            <X size={10} weight="bold" aria-hidden="true" />
          </button>
        </div>
      )}

      {diffLoading && !gitDiff ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-[12.5px] text-[var(--ink-muted)]">
          <CircleNotch size={15} weight="bold" className="animate-spin text-[var(--accent-ink)]" aria-hidden="true" />
          <span>{m.rightPanel.files.loading}</span>
        </div>
      ) : gitDiff && !gitDiff.isGitRepo ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <GitBranch size={22} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
          <p className="text-[13px] text-[var(--ink-secondary)]">{m.rightPanel.diff.notGitRepo}</p>
        </div>
      ) : state.parsedEntries.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <CheckCircle size={22} weight="regular" className="text-[var(--tone-emerald)]" aria-hidden="true" />
          <p className="text-[13px] text-[var(--ink-secondary)]">{m.rightPanel.diff.cleanTree}</p>
          <button
            type="button"
            onClick={() => void onRefreshDiff()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
          >
            <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
            <span>{m.rightPanel.refresh}</span>
          </button>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="fg-scroll-contain min-w-0 flex-1 overflow-y-auto divide-y divide-[var(--edge-whisper)]">
            {state.visibleEntries.map((entry) => {
              const isLargeDiff = entry.totalLines > 250;
              const isExpanded = !isLargeDiff || Boolean(ownRecordGet(state.expandedLargeDiffs, entry.file.path));
              return (
                <DiffFileSection
                  key={entry.file.path}
                  locale={locale}
                  entry={entry}
                  isExpanded={isExpanded}
                  isLargeDiff={isLargeDiff}
                  canDiscardFile={Boolean(props.onDiscardGitFile)}
                  confirmingDiscard={state.confirmDiscardPath === entry.file.path}
                  discarding={state.discardingPath === entry.file.path}
                  fileDecisions={ownRecordGet(state.decisionsByKey, entry.cacheKey) ?? {}}
                  revertingHunkId={state.revertingHunkId}
                  reviewComments={state.reviewComments}
                  commentTarget={state.commentTarget}
                  commentDraft={state.commentDraft}
                  sectionRef={(el) => {
                    if (el) diffSectionRefs.current.set(entry.file.path, el);
                    else diffSectionRefs.current.delete(entry.file.path);
                  }}
                  onSetExpanded={(expanded) =>
                    state.setExpandedLargeDiffs((prev) => withOwnRecordValue(prev, entry.file.path, expanded))
                  }
                  onRequestDiscard={() => state.setConfirmDiscardPath(entry.file.path)}
                  onCancelDiscard={() => state.setConfirmDiscardPath(null)}
                  onConfirmDiscard={() => void state.handleDiscardFileConfirm(entry.file.path)}
                  onKeepHunk={(hunk) => state.handleKeepHunk(entry, hunk)}
                  onRevertHunk={(hunk) => void state.handleRevertHunk(entry, hunk)}
                  onSelectCommentTarget={state.setCommentTarget}
                  onChangeCommentDraft={state.setCommentDraft}
                  onSaveInlineComment={state.handleSaveInlineComment}
                  onDeleteInlineComment={(id) =>
                    state.setReviewComments((prev) => prev.filter((c) => c.id !== id))
                  }
                />
              );
            })}
          </div>

          {diffTreeOpen && (
            <DiffChangedFilesSidebar
              locale={locale}
              files={gitDiff?.files ?? []}
              activePath={state.selectedFileFilter === '__all__' ? null : state.selectedFileFilter}
              onSelectFile={(filePath) => {
                state.setSelectedFileFilter('__all__');
                diffSectionRefs.current.get(filePath)?.scrollIntoView({
                  behavior: 'smooth',
                  block: 'start'
                });
              }}
            />
          )}
        </div>
      )}

      <DiffInlineCommentBar
        locale={locale}
        comments={state.reviewComments}
        onRemoveComment={(id) =>
          state.setReviewComments((prev) => prev.filter((item) => item.id !== id))
        }
        onClearAll={() => state.setReviewComments([])}
        onSendToAgent={state.handleSendAllCommentsToAgent}
      />

      {state.effectiveUndoToast && (
        <DiffUndoToast
          locale={locale}
          toast={state.effectiveUndoToast}
          undoing={state.undoingRevert}
          onUndo={() => void state.handleUndoRevert()}
          onDismiss={state.handleDismissToast}
        />
      )}
    </div>
  );
}
