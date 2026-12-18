import { X } from '@phosphor-icons/react';
import type { ParsedDiffHunk } from '@fugue/client-core';
import type { DiffHunkDecision } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { detectSyntaxLanguage } from '../../utils/syntax-highlight';
import { DiffHunkCard } from './DiffHunkCard';
import type { DiffCommentTarget, DiffInlineReviewComment } from './types';
import type { ParsedDiffFileEntry } from './useDiffReviewState';
import { splitRelativePath, statusLetterMeta } from './workbench-utils';

export interface DiffFileSectionProps {
  locale: EffectiveLocale;
  entry: ParsedDiffFileEntry;
  isExpanded: boolean;
  isLargeDiff: boolean;
  canDiscardFile: boolean;
  confirmingDiscard: boolean;
  discarding: boolean;
  fileDecisions: Record<string, DiffHunkDecision>;
  revertingHunkId: string | null;
  reviewComments: readonly DiffInlineReviewComment[];
  commentTarget: DiffCommentTarget | null;
  commentDraft: string;
  sectionRef: (el: HTMLDivElement | null) => void;
  onSetExpanded: (expanded: boolean) => void;
  onRequestDiscard: () => void;
  onCancelDiscard: () => void;
  onConfirmDiscard: () => void;
  onKeepHunk: (hunk: ParsedDiffHunk) => void;
  onRevertHunk: (hunk: ParsedDiffHunk) => void;
  onSelectCommentTarget: (target: DiffCommentTarget | null) => void;
  onChangeCommentDraft: (next: string) => void;
  onSaveInlineComment: () => void;
  onDeleteInlineComment: (commentId: string) => void;
}

export function DiffFileSection({
  locale,
  entry,
  isExpanded,
  isLargeDiff,
  canDiscardFile,
  confirmingDiscard,
  discarding,
  fileDecisions,
  revertingHunkId,
  reviewComments,
  commentTarget,
  commentDraft,
  sectionRef,
  onSetExpanded,
  onRequestDiscard,
  onCancelDiscard,
  onConfirmDiscard,
  onKeepHunk,
  onRevertHunk,
  onSelectCommentTarget,
  onChangeCommentDraft,
  onSaveInlineComment,
  onDeleteInlineComment
}: DiffFileSectionProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const { file, parsed, totalLines } = entry;
  const { dir, base } = splitRelativePath(file.path);
  const fileLang = detectSyntaxLanguage(file.path);
  const status = statusLetterMeta(file.status);
  const hunks = parsed?.hunks ?? [];

  return (
    <div ref={sectionRef} className="fg-diff-file-section flex flex-col">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-[var(--edge-whisper)] bg-[var(--surface-workbench)] px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={`shrink-0 font-mono text-[11px] font-semibold ${status.colorClass}`}>
            {status.letter}
          </span>
          <span className="min-w-0 truncate font-mono text-[12px]">
            <span className="font-medium text-[var(--ink-primary)]">{base}</span>
            {dir && <span className="ml-1.5 text-[11px] text-[var(--ink-muted)]">{dir}</span>}
          </span>
        </div>

        <div className="inline-flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
          {isLargeDiff && isExpanded && (
            <button
              type="button"
              onClick={() => onSetExpanded(false)}
              className="rounded px-1.5 py-0.5 font-sans text-[11px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              {m.rightPanel.diff.collapsePatch}
            </button>
          )}
          {canDiscardFile &&
            (confirmingDiscard ? (
              <span className="inline-flex items-center gap-1 font-sans">
                <button
                  type="button"
                  disabled={discarding}
                  onClick={onConfirmDiscard}
                  className="rounded bg-[var(--tone-rose-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--tone-rose)] disabled:opacity-45 cursor-pointer"
                >
                  {zh ? '确认撤销?' : 'Discard?'}
                </button>
                <button
                  type="button"
                  aria-label={m.common.cancel}
                  onClick={onCancelDiscard}
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] cursor-pointer"
                >
                  <X size={10} weight="bold" aria-hidden="true" />
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={onRequestDiscard}
                className="rounded px-1.5 py-0.5 font-sans text-[11px] text-[var(--ink-muted)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] cursor-pointer"
              >
                {zh ? '撤销文件' : 'Discard'}
              </button>
            ))}
          <span className="inline-flex items-center gap-1.5">
            {file.additions > 0 && (
              <span className="text-[var(--tone-emerald)]">+{file.additions}</span>
            )}
            {file.deletions > 0 && (
              <span className="text-[var(--tone-rose)]">-{file.deletions}</span>
            )}
          </span>
        </div>
      </div>

      {!isExpanded ? (
        <div className="flex items-center justify-between gap-3 bg-[var(--surface-code)] px-4 py-3 text-[12px]">
          <span className="text-[var(--ink-muted)] tabular-nums">
            {m.rightPanel.diff.expandFullPatch(totalLines)}
          </span>
          <button
            type="button"
            onClick={() => onSetExpanded(true)}
            className="rounded-md bg-[var(--surface-field)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] cursor-pointer"
          >
            {m.rightPanel.diff.expandFullPatch(totalLines)}
          </button>
        </div>
      ) : hunks.length === 0 ? (
        <div className="bg-[var(--surface-code)] px-4 py-3 text-[12px] text-[var(--ink-muted)]">
          {parsed?.isBinary
            ? m.rightPanel.files.binaryFile
            : zh
              ? '无可展开的文本改动块'
              : 'No text diff hunks available'}
        </div>
      ) : (
        hunks.map((hunk) => (
          <DiffHunkCard
            key={hunk.id}
            locale={locale}
            filePath={file.path}
            fileLang={fileLang}
            hunk={hunk}
            decision={fileDecisions[hunk.id] ?? hunk.decision}
            reverting={revertingHunkId === hunk.id}
            reviewComments={reviewComments}
            commentTarget={commentTarget}
            commentDraft={commentDraft}
            onKeepHunk={() => onKeepHunk(hunk)}
            onRevertHunk={() => onRevertHunk(hunk)}
            onSelectCommentTarget={onSelectCommentTarget}
            onChangeCommentDraft={onChangeCommentDraft}
            onSaveInlineComment={onSaveInlineComment}
            onDeleteInlineComment={onDeleteInlineComment}
          />
        ))
      )}
    </div>
  );
}
