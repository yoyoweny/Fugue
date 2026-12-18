import { useEffect, useRef } from 'react';
import type { SwarmBoardEntry } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { formatBoardTimestamp, renderMentionHighlightedText } from './helpers';

export interface SwarmBoardTabProps {
  locale: EffectiveLocale;
  entries: readonly SwarmBoardEntry[];
}

export function SwarmBoardTab({ locale, entries }: SwarmBoardTabProps) {
  const m = getMessages(locale);
  const boardEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (entries.length > 0) {
      boardEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [entries.length]);

  return (
    <div
      data-testid="swarm-board-tab"
      className="fg-scroll-contain min-h-0 flex-1 divide-y divide-[var(--edge-whisper)] overflow-y-auto px-3.5 pb-4"
    >
      {entries.length === 0 ? (
        <p className="py-8 text-center text-[12px] text-[var(--ink-muted)]">
          {m.rightPanel.swarm.emptyBoard}
        </p>
      ) : (
        entries.map((entry) => (
          <article key={entry.seq} className="py-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
                  #{entry.seq}
                </span>
                <span className="truncate rounded bg-[var(--surface-field)] px-1.5 py-0.5 text-[11.5px] font-semibold text-[var(--ink-primary)]">
                  {entry.authorName}
                </span>
                {entry.mentions.length > 0 &&
                  entry.mentions.map((mention) => {
                    const clean = mention.replace(/^@+/, '');
                    return (
                      <span
                        key={clean}
                        className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--accent-ink)]"
                      >
                        @{clean}
                      </span>
                    );
                  })}
              </div>
              <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
                {formatBoardTimestamp(entry.timestamp)}
              </span>
            </div>
            <p className="mt-1 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
              {renderMentionHighlightedText(entry.content)}
            </p>
          </article>
        ))
      )}
      <div ref={boardEndRef} />
    </div>
  );
}
