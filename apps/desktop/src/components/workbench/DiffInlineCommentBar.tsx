import { ArrowBendUpLeft, X } from '@phosphor-icons/react';
import { getMessages, type EffectiveLocale } from '../../i18n';
import type { DiffInlineReviewComment } from './types';
import { pathBasename } from './workbench-utils';

export interface DiffInlineCommentBarProps {
  locale: EffectiveLocale;
  comments: readonly DiffInlineReviewComment[];
  onRemoveComment: (id: string) => void;
  onClearAll: () => void;
  onSendToAgent: () => void;
}

export function DiffInlineCommentBar({
  locale,
  comments,
  onRemoveComment,
  onClearAll,
  onSendToAgent
}: DiffInlineCommentBarProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  if (comments.length === 0) {
    return null;
  }

  return (
    <div
      data-testid="diff-inline-comment-bar"
      data-batch-count={comments.length}
      className="flex shrink-0 flex-col gap-1.5 border-t border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-3.5 py-2"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {comments.slice(0, 4).map((item) => (
          <span
            key={item.id}
            className="inline-flex max-w-[180px] items-center gap-1 rounded-md bg-[var(--surface-field)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)]"
            title={`${item.filePath}${item.lineNumber !== null ? `:${item.lineNumber}` : ''} — ${item.comment}`}
          >
            <span className="truncate font-mono text-[10.5px] text-[var(--accent-ink)]">
              {pathBasename(item.filePath)}
              {item.lineNumber !== null ? `:${item.lineNumber}` : ''}
            </span>
            <button
              type="button"
              aria-label={m.common.delete}
              onClick={() => onRemoveComment(item.id)}
              className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <X size={9} weight="bold" aria-hidden="true" />
            </button>
          </span>
        ))}
        {comments.length > 4 && (
          <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
            +{comments.length - 4}
          </span>
        )}
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] text-[var(--ink-secondary)]">
          {zh
            ? `已收集 ${comments.length} 条行内批注`
            : `${comments.length} inline comment${comments.length === 1 ? '' : 's'} ready`}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onClearAll}
            className="rounded-md px-2 py-1 text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            {m.rightPanel.clear}
          </button>
          <button
            type="button"
            data-action="send-diff-comments"
            onClick={onSendToAgent}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
          >
            <ArrowBendUpLeft size={13} weight="regular" aria-hidden="true" />
            <span>{m.rightPanel.diff.sendCommentsToAgent}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
