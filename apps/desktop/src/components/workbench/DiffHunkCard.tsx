import { useState } from 'react';
import { ArrowUUpLeft, CaretDown, CaretRight, Check, Plus, X } from '@phosphor-icons/react';
import type { ParsedDiffHunk, ParsedDiffLine } from '@fugue/client-core';
import type { DiffHunkDecision } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import {
  shouldUseChunkedHighlighting,
  useLazyHighlightVisible
} from '../../utils/chunked-highlight';
import type { SyntaxLanguage } from '../../utils/syntax-highlight';
import { renderSyntaxTokens } from './FileGlyph';
import type { DiffCommentTarget, DiffInlineReviewComment } from './types';

export interface DiffHunkCardProps {
  locale: EffectiveLocale;
  filePath: string;
  fileLang: SyntaxLanguage;
  hunk: ParsedDiffHunk;
  decision: DiffHunkDecision;
  reverting: boolean;
  reviewComments: readonly DiffInlineReviewComment[];
  commentTarget: DiffCommentTarget | null;
  commentDraft: string;
  onKeepHunk: () => void;
  onRevertHunk: () => void;
  onSelectCommentTarget: (target: DiffCommentTarget | null) => void;
  onChangeCommentDraft: (next: string) => void;
  onSaveInlineComment: () => void;
  onDeleteInlineComment: (commentId: string) => void;
}

function toCommentLineKind(kind: ParsedDiffLine['kind']): 'add' | 'del' | 'context' {
  if (kind === 'addition') return 'add';
  if (kind === 'deletion') return 'del';
  return 'context';
}

export function DiffHunkCard({
  locale,
  filePath,
  fileLang,
  hunk,
  decision,
  reverting,
  reviewComments,
  commentTarget,
  commentDraft,
  onKeepHunk,
  onRevertHunk,
  onSelectCommentTarget,
  onChangeCommentDraft,
  onSaveInlineComment,
  onDeleteInlineComment
}: DiffHunkCardProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const isCollapsed =
    userExpanded !== null ? !userExpanded : decision === 'kept' || decision === 'reverted';
  const isLargeHunk = shouldUseChunkedHighlighting(hunk.lines.length);
  const { ref: hunkBodyRef, visible: hunkHighlightReady } = useLazyHighlightVisible(!isLargeHunk);

  return (
    <div
      data-testid="diff-hunk-card"
      data-hunk-id={hunk.id}
      data-hunk-decision={decision}
      className={`flex flex-col border-b border-[var(--edge-whisper)] last:border-b-0 ${
        decision === 'reverted' ? 'opacity-65' : ''
      }`}
    >
      {/* Flat Hunk Header Bar with Inline Keep / Revert */}
      <div className="flex items-center justify-between gap-2 bg-[var(--surface-field)] px-3 py-1.5">
        <button
          type="button"
          aria-expanded={!isCollapsed}
          onClick={() => setUserExpanded(isCollapsed)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-mono text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
        >
          {isCollapsed ? (
            <CaretRight size={10} weight="bold" className="shrink-0" aria-hidden="true" />
          ) : (
            <CaretDown size={10} weight="bold" className="shrink-0" aria-hidden="true" />
          )}
          <span className="truncate">{hunk.header}</span>
          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
            {hunk.additions > 0 && (
              <span className="text-[var(--tone-emerald)]">+{hunk.additions}</span>
            )}
            {hunk.deletions > 0 && (
              <span className="text-[var(--tone-rose)]">-{hunk.deletions}</span>
            )}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {decision === 'kept' && (
            <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--tone-emerald)]">
              <Check size={11} weight="bold" aria-hidden="true" />
              <span>{zh ? '已保留' : 'Kept'}</span>
            </span>
          )}
          {decision === 'reverted' && (
            <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--tone-rose)]">
              <span>{zh ? '已回滚' : 'Reverted'}</span>
            </span>
          )}

          <button
            type="button"
            data-action="keep-hunk"
            disabled={reverting || decision === 'kept'}
            onClick={onKeepHunk}
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--tone-emerald-soft)] hover:text-[var(--tone-emerald)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <Check size={11} weight="bold" aria-hidden="true" />
            <span>{m.rightPanel.diff.keepHunk}</span>
          </button>

          <button
            type="button"
            data-action="revert-hunk"
            disabled={reverting || decision === 'reverted'}
            onClick={onRevertHunk}
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <ArrowUUpLeft size={11} weight="regular" aria-hidden="true" />
            <span>
              {reverting ? (zh ? '回滚中…' : 'Reverting…') : m.rightPanel.diff.revertHunk}
            </span>
          </button>
        </div>
      </div>

      {/* Syntax-Highlighted Unified Diff Lines */}
      {!isCollapsed && (
        <div
          ref={hunkBodyRef}
          data-diff-lazy-chunked={isLargeHunk ? 'true' : 'false'}
          className="fg-code-scroll overflow-x-auto bg-[var(--surface-code)] py-1 font-mono text-[12px] leading-[1.6]"
        >
          <div className="w-full">
            {hunk.lines.map((line, idx) => {
              if (line.kind === 'no_newline') {
                return (
                  <div
                    key={idx}
                    className="px-10 py-0.5 text-[11px] italic text-[var(--ink-muted)]"
                  >
                    {line.text}
                  </div>
                );
              }

              const commentKind = toCommentLineKind(line.kind);
              const rowBg =
                line.kind === 'addition'
                  ? 'bg-[var(--tone-emerald-soft)]'
                  : line.kind === 'deletion'
                    ? 'bg-[var(--tone-rose-soft)]'
                    : '';
              const gutterSign =
                line.kind === 'addition' ? '+' : line.kind === 'deletion' ? '-' : ' ';
              const gutterColor =
                line.kind === 'addition'
                  ? 'text-[var(--tone-emerald)]'
                  : line.kind === 'deletion'
                    ? 'text-[var(--tone-rose)]'
                    : 'text-[var(--ink-muted)]';
              const displayLineNo = line.newLineNumber ?? line.oldLineNumber ?? null;
              const rowKey = `${hunk.id}::${idx}`;
              const isCommentingRow = commentTarget?.key === rowKey;
              const rowComments = reviewComments.filter(
                (item) =>
                  item.filePath === filePath &&
                  item.lineNumber === displayLineNo &&
                  item.lineKind === commentKind
              );

              return (
                <div key={idx} className="flex flex-col">
                  <div className={`group/diffline flex items-start px-2 ${rowBg}`}>
                    <button
                      type="button"
                      data-action="add-diff-comment"
                      aria-label={m.rightPanel.diff.addLineComment}
                      title={m.rightPanel.diff.addLineComment}
                      onClick={() => {
                        if (isCommentingRow) {
                          onSelectCommentTarget(null);
                          onChangeCommentDraft('');
                        } else {
                          onSelectCommentTarget({
                            key: rowKey,
                            filePath,
                            lineNumber: displayLineNo,
                            lineKind: commentKind,
                            lineText: line.text
                          });
                          onChangeCommentDraft('');
                        }
                      }}
                      className={`mt-[2px] mr-1 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded bg-[var(--accent)] text-[var(--accent-contrast)] transition-opacity cursor-pointer ${
                        isCommentingRow
                          ? 'opacity-100'
                          : 'opacity-0 group-hover/diffline:opacity-100 focus-visible:opacity-100'
                      }`}
                    >
                      <Plus size={10} weight="bold" aria-hidden="true" />
                    </button>
                    <span
                      aria-hidden="true"
                      className="inline-block w-8 shrink-0 select-none pr-2 text-right text-[11px] tabular-nums text-[var(--ink-muted)]"
                    >
                      {displayLineNo ?? ''}
                    </span>
                    <span
                      aria-hidden="true"
                      className={`inline-block w-4 shrink-0 select-none text-center ${gutterColor}`}
                    >
                      {gutterSign}
                    </span>
                    <span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] pr-3">
                      {!isLargeHunk || hunkHighlightReady || idx < 120
                        ? renderSyntaxTokens(line.text, fileLang)
                        : line.text}
                    </span>
                  </div>

                  {rowComments.map((rc) => (
                    <div
                      key={rc.id}
                      className="flex items-center justify-between gap-2 bg-[var(--accent-soft)] px-3 py-1.5 font-sans text-[12px] text-[var(--ink-primary)]"
                    >
                      <span className="min-w-0 flex-1 truncate">
                        <span className="mr-1.5 font-mono text-[11px] text-[var(--accent-ink)]">
                          L{rc.lineNumber ?? '?'}
                        </span>
                        {rc.comment}
                      </span>
                      <button
                        type="button"
                        aria-label={m.common.delete}
                        onClick={() => onDeleteInlineComment(rc.id)}
                        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                      >
                        <X size={10} weight="bold" aria-hidden="true" />
                      </button>
                    </div>
                  ))}

                  {isCommentingRow && (
                    <div className="flex items-center gap-2 border-y border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-3 py-2 font-sans">
                      <input
                        type="text"
                        autoFocus
                        value={commentDraft}
                        onChange={(e) => onChangeCommentDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            onSaveInlineComment();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            onSelectCommentTarget(null);
                            onChangeCommentDraft('');
                          }
                        }}
                        placeholder={
                          zh
                            ? `对第 ${displayLineNo ?? '?'} 行添加批注…`
                            : `Comment on line ${displayLineNo ?? '?'}…`
                        }
                        className="h-7 min-w-0 flex-1 rounded-lg bg-[var(--surface-field)] px-2.5 text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-focus-ring)]"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          onSelectCommentTarget(null);
                          onChangeCommentDraft('');
                        }}
                        className="rounded-md px-2 py-1 text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                      >
                        {m.common.cancel}
                      </button>
                      <button
                        type="button"
                        disabled={!commentDraft.trim()}
                        onClick={onSaveInlineComment}
                        className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-35 cursor-pointer"
                      >
                        {zh ? '添加' : 'Add'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
