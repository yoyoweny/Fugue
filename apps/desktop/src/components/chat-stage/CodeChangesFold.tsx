import { CaretDown, CaretRight } from '@phosphor-icons/react';
import type { Messages } from '../../i18n';
import type { MultiAgentDiffCard } from '../../state/workbench-types';
import { renderUnifiedDiff } from '../chat/ToolStepTimeline';

export interface CodeChangesFoldProps {
  diffs: readonly MultiAgentDiffCard[];
  totals: { additions: number; deletions: number };
  expanded: boolean;
  onToggle: () => void;
  m: Messages;
}

export function CodeChangesFold({
  diffs,
  totals,
  expanded,
  onToggle,
  m
}: CodeChangesFoldProps) {
  if (diffs.length === 0) {
    return null;
  }

  return (
    <section
      data-testid="chat-code-changes"
      className="mt-6 flex flex-col gap-2"
      aria-label={m.chat.changesTitle(diffs.length)}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 rounded-xl bg-[var(--surface-rail)] px-3 py-2 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-field)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer select-none"
      >
        <span className="flex min-w-0 items-center gap-1.5 font-medium">
          {expanded ? (
            <CaretDown size={11} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          ) : (
            <CaretRight size={11} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          )}
          <span className="truncate">{m.chat.changesTitle(diffs.length)}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[11.5px]">
          {totals.additions > 0 && (
            <span className="text-[var(--tone-emerald)]">+{totals.additions}</span>
          )}
          {totals.deletions > 0 && (
            <span className="text-[var(--tone-rose)]">-{totals.deletions}</span>
          )}
        </span>
      </button>

      {expanded && (
        <div className="flex max-h-[300px] flex-col gap-1.5 overflow-y-auto">
          {diffs.map((diff) => (
            <details key={diff.id} className="overflow-hidden rounded-xl bg-[var(--surface-code)]">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-[var(--surface-hover)] transition-colors">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-mono text-[12.5px] font-medium text-[var(--ink-primary)]">
                    {diff.filePath}
                  </span>
                  <span className="shrink-0 text-[12px] text-[var(--ink-muted)]">
                    {diff.agentLabel}
                  </span>
                  {diff.branchName && (
                    <span className="shrink-0 rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                      {diff.branchName}
                    </span>
                  )}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[12px]">
                  <span className="text-[var(--tone-emerald)]">+{diff.additions}</span>
                  <span className="text-[var(--tone-rose)]">-{diff.deletions}</span>
                </span>
              </summary>
              <div className="overflow-x-auto px-3.5 pb-3 pt-1 font-mono text-[12px] leading-relaxed">
                {diff.summary && (
                  <p className="mb-2 font-sans text-[12.5px] text-[var(--ink-secondary)]">
                    {diff.summary}
                  </p>
                )}
                <pre>{renderUnifiedDiff(diff.diffPreview)}</pre>
              </div>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
