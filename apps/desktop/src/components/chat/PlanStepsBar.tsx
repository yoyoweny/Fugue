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
import type { AgentPlanSnapshot, AgentPlanStep } from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';

export interface PlanProgressSummary {
  total: number;
  completed: number;
  activeStep?: AgentPlanStep;
  allDone: boolean;
}

export function summarizePlanProgress(plan: AgentPlanSnapshot): PlanProgressSummary {
  const total = plan.steps.length;
  let completed = 0;
  let activeStep: AgentPlanStep | undefined;
  for (const step of plan.steps) {
    if (step.status === 'completed' || step.status === 'skipped') {
      completed += 1;
    } else if (!activeStep && step.status === 'in_progress') {
      activeStep = step;
    }
  }
  return {
    total,
    completed,
    ...(activeStep ? { activeStep } : {}),
    allDone: total > 0 && completed === total
  };
}

export interface PlanStepsBarProps {
  locale: EffectiveLocale;
  plan: AgentPlanSnapshot | null | undefined;
  onApprovePlan?: () => void | Promise<void>;
  onDismiss?: () => void;
}

export function PlanStepsBar({
  locale,
  plan,
  onApprovePlan,
  onDismiss
}: PlanStepsBarProps) {
  const [expanded, setExpanded] = useState(true);
  const [approving, setApproving] = useState(false);

  const awaitingApproval = Boolean(plan?.awaitingApproval);
  const updatedAt = plan?.updatedAt;

  // Auto-open when a fresh plan requests explicit approval.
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

  const handleApprove = async () => {
    if (!onApprovePlan || approving) {
      return;
    }
    setApproving(true);
    try {
      await onApprovePlan();
    } finally {
      setApproving(false);
    }
  };

  return (
    <section
      data-testid="plan-steps-bar"
      aria-label={heading}
      className="overflow-hidden rounded-xl bg-[var(--surface-rail)] ring-1 ring-inset ring-[var(--edge-whisper)]"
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

        <div className="flex shrink-0 items-center gap-1.5">
          {plan.awaitingApproval && onApprovePlan && (
            <button
              type="button"
              data-testid="plan-approve-btn"
              disabled={approving}
              onClick={() => void handleApprove()}
              className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-50 transition-colors cursor-pointer"
            >
              {approving
                ? isZh
                  ? '提交中…'
                  : 'Approving…'
                : isZh
                  ? '同意执行方案'
                  : 'Approve Plan'}
            </button>
          )}

          <button
            type="button"
            aria-expanded={expanded}
            aria-label={
              expanded
                ? isZh
                  ? '收起方案步骤'
                  : 'Collapse plan steps'
                : isZh
                  ? '展开方案步骤'
                  : 'Expand plan steps'
            }
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            {expanded ? (
              <CaretDown size={12} weight="bold" aria-hidden="true" />
            ) : (
              <CaretRight size={12} weight="bold" aria-hidden="true" />
            )}
          </button>

          {summary.allDone && onDismiss && (
            <button
              type="button"
              aria-label={isZh ? '关闭已完成方案' : 'Dismiss completed plan'}
              onClick={onDismiss}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              <X size={12} weight="bold" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Expanded Flat Steps List */}
      {expanded && (
        <ol
          data-testid="plan-steps-list"
          className="flex max-h-[168px] flex-col gap-1.5 overflow-y-auto border-t border-[var(--edge-whisper)] px-3.5 py-2"
        >
          {plan.steps.map((step) => (
            <li
              key={step.id}
              data-step-status={step.status}
              className="flex items-start gap-2 text-[12px] leading-snug"
            >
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
    </section>
  );
}
