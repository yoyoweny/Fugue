import { useEffect, useState } from 'react';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import type { UserChoiceAnswer } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import type { PendingUserChoice, ResolvedUserChoice } from '../../../state/workbench-types';
import { resolveInteractionScopedKey } from '../../../state/store-helpers';
import { ChoiceCard, ResolvedChoicePill } from '../../ChoiceCard';

export interface PendingChoicesListProps {
  locale: EffectiveLocale;
  choices: readonly PendingUserChoice[];
  onSubmitChoice: (callIdOrScopedKey: string, answer: UserChoiceAnswer) => void | Promise<void>;
}

export function PendingChoicesList({
  locale,
  choices,
  onSubmitChoice
}: PendingChoicesListProps) {
  const m = getMessages(locale);
  const [queueIndex, setQueueIndex] = useState(0);

  useEffect(() => {
    setQueueIndex((prev) => {
      if (choices.length === 0) {
        return 0;
      }
      return Math.min(prev, choices.length - 1);
    });
  }, [choices.length]);

  if (choices.length === 0) {
    return null;
  }

  const safeIdx = Math.max(0, Math.min(choices.length - 1, queueIndex));
  const activeChoice = choices[safeIdx];
  if (!activeChoice) {
    return null;
  }
  const key = resolveInteractionScopedKey(activeChoice);

  return (
    <section
      data-testid="choice-dock"
      className="flex shrink-0 flex-col gap-1.5"
      aria-label={m.choice.regionLabel}
    >
      {choices.length > 1 && (
        <div
          data-testid="choice-queue-pager"
          className="flex items-center justify-end gap-1 px-1 text-[11px] tabular-nums text-[var(--ink-muted)]"
        >
          <button
            type="button"
            aria-label={locale === 'zh-CN' ? '上一个待选项' : 'Previous pending choice'}
            disabled={safeIdx <= 0}
            onClick={() => setQueueIndex(Math.max(0, safeIdx - 1))}
            className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <CaretLeft size={11} weight="bold" aria-hidden="true" />
          </button>
          <span className="font-mono text-[11px] text-[var(--ink-primary)]">
            {safeIdx + 1} / {choices.length}
          </span>
          <button
            type="button"
            aria-label={locale === 'zh-CN' ? '下一个待选项' : 'Next pending choice'}
            disabled={safeIdx >= choices.length - 1}
            onClick={() => setQueueIndex(Math.min(choices.length - 1, safeIdx + 1))}
            className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <CaretRight size={11} weight="bold" aria-hidden="true" />
          </button>
        </div>
      )}
      <ChoiceCard
        key={key}
        locale={locale}
        choice={activeChoice}
        onSubmit={(_callId, answer) => onSubmitChoice(key, answer)}
      />
    </section>
  );
}

export interface ResolvedChoicesStripProps {
  locale: EffectiveLocale;
  choices: readonly ResolvedUserChoice[];
  className?: string;
}

export function ResolvedChoicesStrip({
  locale,
  choices,
  className = 'flex flex-wrap items-center gap-1.5'
}: ResolvedChoicesStripProps) {
  if (choices.length === 0) {
    return null;
  }
  return (
    <div className={className}>
      {choices.map((resolved) => (
        <ResolvedChoicePill
          key={resolveInteractionScopedKey(resolved)}
          locale={locale}
          resolved={resolved}
        />
      ))}
    </div>
  );
}
