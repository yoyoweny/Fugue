import { useEffect, useState } from 'react';
import {
  CaretDown,
  CaretRight,
  CheckCircle,
  Circle,
  CircleNotch,
  ListChecks,
  MinusCircle,
  X
} from '@phosphor-icons/react';
import type { AgentPlanSnapshot, ExecutionMode } from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { summarizePlanProgress } from '../chat/PlanStepsBar';

export interface PlanActionBarProps {
  locale: EffectiveLocale;
  plan: AgentPlanSnapshot | null | undefined;
  executionMode: ExecutionMode;
  onApprovePlan?: () => void | Promise<void>;
  onChangeExecutionMode?: (mode: ExecutionMode) => void;
  onRevisePlan?: () => void;
  onDismiss?: () => void;
}

/**
 * Flat PlanPart action bar per `desktop-v1-spec.zh-CN.md` §4:
 * - Renders flat numbered steps (zero nested cards)
 * - When `plan.awaitingApproval` or plan completes in `executionMode === 'plan'`, surfaces clear
 *   primary/secondary bottom actions: "确认方案并开始执行（切至 Build）" / "补充修改意见".
 */
export function PlanActionBar({
  locale,
  plan,
  executionMode,
  onApprovePlan,
  onChangeExecutionMode,
  onRevisePlan,
  onDismiss
}: PlanActionBarProps) {
  const m = getMessages(locale);
  const [expanded, setExpanded] = useState(true);
  const [approving, setApproving] = useState(false);

  const awaitingApproval = Boolean(plan?.awaitingApproval);
  const updatedAt = plan?.updatedAt;

  useEffect(() => {
    if (awaitingApproval) {
      setExpanded(true);
    }
  }, [awaitingApproval, updatedAt]);

  if (!plan || plan.steps.length === 0) {
    return null;
  }

  const summary = summarizePlanProgress(plan);
  const isZh = locale === 'zh-CN';
  const heading = plan.title?.trim() || (isZh ? '执行方案' : 'Execution Plan');
  const showBottomActions = Boolean(
    plan.awaitingApproval || (executionMode === 'plan' && summary.allDone)
  );

  const handleApproveAndBuild = async () => {
    if (approving) {
      return;
    }
    setApproving(true);
    try {
      onChangeExecutionMode?.('build');
      await onApprovePlan?.();
    } finally {
      setApproving(false);
    }
  };

  return (
    <section
      data-testid="plan-action-bar"
      aria-label={heading}
      className="overflow-hidden rounded-2xl border border-[var(--edge-subtle)] bg-[var(--surface-rail)]"
    >
      {/* Flat Header Row */}
      <div className="flex items-center justify-between gap-2 px-3.5 py-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
        >
          <ListChecks
            size={14}
            weight="regular"
            className="shrink-0 text-[var(--ink-secondary)]"
            aria-hidden="true"
          />
          <span className="truncate text-[12.5px] font-medium text-[var(--ink-primary)]">
            {heading}
          </span>
          <span
            data-testid="plan-steps-progress"
            className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-muted)]"
          >
            {summary.completed}/{summary.total}
          </span>
          {!expanded && summary.activeStep && (
            <span className="min-w-0 truncate text-[11.5px] text-[var(--ink-muted)]">
              · {summary.activeStep.title}
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? m.common.collapse : m.common.expand}
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            {expanded ? (
              <CaretDown size={12} weight="bold" aria-hidden="true" />
            ) : (
              <CaretRight size={12} weight="bold" aria-hidden="true" />
            )}
          </button>

          {summary.allDone && !showBottomActions && onDismiss && (
            <button
              type="button"
              aria-label={m.common.close}
              onClick={onDismiss}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <X size={12} weight="bold" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Flat Numbered Steps List (zero nested cards) */}
      {expanded && (
        <ol
          data-testid="plan-steps-list"
          className="flex max-h-[180px] flex-col gap-1.5 overflow-y-auto border-t border-[var(--edge-whisper)] px-3.5 py-2.5"
        >
          {plan.steps.map((step, idx) => (
            <li
              key={step.id}
              data-step-status={step.status}
              className="flex items-start gap-2 text-[12.5px] leading-snug"
            >
              <span className="mt-0.5 w-4 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--ink-muted)]">
                {idx + 1}.
              </span>
              {step.status === 'completed' ? (
                <CheckCircle
                  size={14}
                  weight="fill"
                  className="mt-0.5 shrink-0 text-[var(--tone-emerald)]"
                  aria-hidden="true"
                />
              ) : step.status === 'in_progress' ? (
                <CircleNotch
                  size={14}
                  weight="bold"
                  className="mt-0.5 shrink-0 animate-spin text-[var(--accent-ink)]"
                  aria-hidden="true"
                />
              ) : step.status === 'skipped' ? (
                <MinusCircle
                  size={14}
                  weight="regular"
                  className="mt-0.5 shrink-0 text-[var(--ink-muted)] opacity-60"
                  aria-hidden="true"
                />
              ) : (
                <Circle
                  size={14}
                  weight="regular"
                  className="mt-0.5 shrink-0 text-[var(--ink-muted)]"
                  aria-hidden="true"
                />
              )}
              <span
                className={
                  step.status === 'completed'
                    ? 'text-[var(--ink-muted)] line-through'
                    : step.status === 'in_progress'
                      ? 'font-medium text-[var(--ink-primary)]'
                      : step.status === 'skipped'
                        ? 'text-[var(--ink-muted)] line-through opacity-65'
                        : 'text-[var(--ink-secondary)]'
                }
              >
                {step.title}
              </span>
            </li>
          ))}
        </ol>
      )}

      {/* Primary / Secondary Confirmation Row */}
      {showBottomActions && (
        <div
          data-testid="plan-confirm-actions"
          className="flex flex-wrap items-center gap-2 border-t border-[var(--edge-whisper)] px-3.5 py-2"
        >
          <button
            type="button"
            data-testid="plan-confirm-build-btn"
            disabled={approving}
            onClick={() => void handleApproveAndBuild()}
            className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-50 transition-colors cursor-pointer"
          >
            {approving ? (isZh ? '提交中…' : 'Approving…') : m.chat.confirmPlanAndBuild}
          </button>
          <button
            type="button"
            data-testid="plan-revise-btn"
            onClick={() => onRevisePlan?.()}
            className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
          >
            {m.chat.revisePlan}
          </button>
        </div>
      )}
    </section>
  );
}
