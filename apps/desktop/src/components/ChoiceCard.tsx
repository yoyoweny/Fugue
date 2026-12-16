import { useRef, useState, type KeyboardEvent } from 'react';
import { Check, ListChecks, X } from '@phosphor-icons/react';
import type { UserChoiceAnswer } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../i18n';
import type { PendingUserChoice, ResolvedUserChoice } from '../state/demo-data';

export interface ChoiceCardProps {
  locale: EffectiveLocale;
  choice: PendingUserChoice;
  onSubmit: (callId: string, answer: UserChoiceAnswer) => void | Promise<void>;
}

export function ChoiceCard({ locale, choice, onSubmit }: ChoiceCardProps) {
  const m = getMessages(locale);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [customText, setCustomText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const isComposingRef = useRef(false);

  const canSubmit = !submitting && (selectedIds.length > 0 || customText.trim().length > 0);

  const handleToggleOption = (optionId: string) => {
    if (submitting) {
      return;
    }
    if (choice.allowMultiple) {
      setSelectedIds((prev) =>
        prev.includes(optionId) ? prev.filter((id) => id !== optionId) : [...prev, optionId]
      );
      return;
    }
    setSelectedIds([optionId]);
    if (customText.length > 0) {
      setCustomText('');
    }
  };

  const handleConfirm = async () => {
    if (!canSubmit) {
      return;
    }
    setSubmitting(true);
    try {
      const trimmedCustom = customText.trim();
      await onSubmit(choice.callId, {
        selectedOptionIds: selectedIds,
        ...(trimmedCustom ? { customText: trimmedCustom } : {})
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSkip = async () => {
    if (submitting) {
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit(choice.callId, {
        selectedOptionIds: [],
        cancelled: true
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCustomKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const native = event.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
    if (isComposingRef.current || native.isComposing || native.keyCode === 229) {
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (canSubmit) {
        void handleConfirm();
      }
    }
  };

  const handleCardKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const native = event.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
    if (
      submitting ||
      isComposingRef.current ||
      native.isComposing ||
      native.keyCode === 229 ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return;
    }
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      return;
    }
    if (event.key >= '1' && event.key <= '9') {
      const idx = Number.parseInt(event.key, 10) - 1;
      const opt = choice.options[idx];
      if (opt) {
        event.preventDefault();
        handleToggleOption(opt.id);
      }
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && canSubmit) {
      const targetRole =
        target instanceof HTMLElement ? target.getAttribute('role') : null;
      if (targetRole === 'radio' || targetRole === 'checkbox') {
        event.preventDefault();
        void handleConfirm();
      }
    }
  };

  return (
    <article
      data-testid="choice-card"
      aria-label={m.choice.regionLabel}
      onKeyDown={handleCardKeyDown}
      className="flex max-h-[min(480px,56vh)] shrink-0 flex-col overflow-hidden rounded-2xl bg-[var(--surface-elevated)] ring-1 ring-inset ring-[var(--edge-subtle)] shadow-[var(--shadow-composer)]"
    >
      {/* Header */}
      <div className="flex shrink-0 items-start justify-between gap-3 px-4 pt-3.5 pb-2.5">
        <div className="flex min-w-0 items-start gap-2.5">
          <span
            aria-hidden="true"
            className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-field)] text-[var(--ink-primary)]"
          >
            <ListChecks size={14} weight="regular" />
          </span>
          <h3 className="text-pretty text-[14px] font-semibold leading-snug text-[var(--ink-primary)]">
            {choice.question}
          </h3>
        </div>

        <span className="mt-0.5 shrink-0 text-[11px] font-medium text-[var(--ink-muted)]">
          {choice.allowMultiple ? m.choice.multiHint : m.choice.singleHint}
        </span>
      </div>

      {/* Options (scrolls internally only when tall; footer stays permanently pinned) */}
      <div
        role={choice.allowMultiple ? 'group' : 'radiogroup'}
        data-testid="choice-card-options"
        aria-label={choice.question}
        className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 pb-3"
      >
        {choice.options.map((opt, idx) => {
          const selected = selectedIds.includes(opt.id);
          return (
            <button
              key={opt.id}
              type="button"
              role={choice.allowMultiple ? 'checkbox' : 'radio'}
              aria-checked={selected}
              disabled={submitting}
              onClick={() => handleToggleOption(opt.id)}
              className={`flex w-full shrink-0 items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-colors cursor-pointer disabled:opacity-60 ${
                selected
                  ? 'bg-[var(--surface-field)] ring-1 ring-inset ring-[var(--edge-subtle)]'
                  : 'bg-transparent ring-1 ring-inset ring-transparent hover:bg-[var(--surface-hover)]'
              }`}
            >
              <span
                aria-hidden="true"
                className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center transition-colors ${
                  choice.allowMultiple ? 'rounded-md' : 'rounded-full'
                } ${
                  selected
                    ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                    : 'ring-1 ring-inset ring-[var(--edge-subtle)]'
                }`}
              >
                {selected &&
                  (choice.allowMultiple ? (
                    <Check size={11} weight="bold" />
                  ) : (
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-contrast)]" />
                  ))}
              </span>

              <span className="min-w-0 flex-1 flex flex-col gap-0.5">
                <span className="text-[13px] font-medium leading-snug text-[var(--ink-primary)]">
                  {opt.label}
                </span>
                {opt.description && (
                  <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                    {opt.description}
                  </span>
                )}
              </span>

              {idx < 9 && (
                <span
                  aria-hidden="true"
                  className="mt-0.5 shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-muted)] opacity-55"
                >
                  {idx + 1}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Pinned Custom Input + Action Footer (never clipped at any window height) */}
      <div data-testid="choice-card-footer" className="shrink-0">
        {choice.allowCustomInput && (
          <div className="px-3 pb-3">
            <input
              type="text"
              value={customText}
              disabled={submitting}
              onChange={(e) => {
                const next = e.target.value;
                setCustomText(next);
                if (!choice.allowMultiple && next.trim().length > 0 && selectedIds.length > 0) {
                  setSelectedIds([]);
                }
              }}
              onCompositionStart={() => {
                isComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false;
              }}
              onKeyDown={handleCustomKeyDown}
              placeholder={m.choice.customInputPlaceholder}
              aria-label={m.choice.customInputPlaceholder}
              className="w-full rounded-xl bg-[var(--surface-field)] px-3 py-2 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] ring-1 ring-inset ring-[var(--edge-whisper)] focus:outline-none focus:ring-[var(--accent-focus-ring)] disabled:opacity-60"
            />
          </div>
        )}

        <div className="flex items-center justify-between gap-2 border-t border-[var(--edge-whisper)] bg-[var(--surface-rail)] px-4 py-2.5">
          <button
            type="button"
            data-testid="choice-skip-btn"
            disabled={submitting}
            onClick={() => void handleSkip()}
            className="rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40 transition-colors cursor-pointer"
          >
            {m.choice.skip}
          </button>

          <button
            type="button"
            data-testid="choice-confirm-btn"
            disabled={!canSubmit}
            onClick={() => void handleConfirm()}
            className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            {submitting ? m.choice.submitting : m.choice.confirm}
          </button>
        </div>
      </div>
    </article>
  );
}

export interface ResolvedChoicePillProps {
  locale: EffectiveLocale;
  resolved: ResolvedUserChoice;
}

export function ResolvedChoicePill({ locale, resolved }: ResolvedChoicePillProps) {
  const m = getMessages(locale);

  if (resolved.cancelled) {
    return (
      <div
        title={resolved.question}
        className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[var(--surface-rail)] px-3 py-1 text-[12px] text-[var(--ink-secondary)] ring-1 ring-inset ring-[var(--edge-whisper)]"
      >
        <X size={12} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
        <span className="truncate">{m.choice.skippedLabel}</span>
      </div>
    );
  }

  const labelList =
    resolved.selectedLabels.length > 0
      ? [...resolved.selectedLabels]
      : resolved.selectedOptionIds.map(
          (id) => resolved.options.find((opt) => opt.id === id)?.label ?? id
        );
  if (resolved.customText && resolved.customText.trim().length > 0) {
    labelList.push(resolved.customText.trim());
  }
  const summary = labelList.join(' · ') || m.choice.skippedLabel;

  return (
    <div
      title={resolved.question}
      className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-[var(--surface-rail)] px-3 py-1 text-[12px] text-[var(--ink-secondary)] ring-1 ring-inset ring-[var(--edge-whisper)]"
    >
      <Check
        size={12}
        weight="bold"
        className="shrink-0 text-[var(--tone-emerald)]"
        aria-hidden="true"
      />
      <span className="shrink-0">{m.choice.selectedPrefix}</span>
      <span className="truncate font-medium text-[var(--ink-primary)]">{summary}</span>
    </div>
  );
}
