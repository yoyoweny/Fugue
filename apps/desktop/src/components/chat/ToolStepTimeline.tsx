import { useEffect, useMemo, useRef, useState } from 'react';
import { CaretDown, CaretRight, Check, CircleNotch, XCircle } from '@phosphor-icons/react';
import { groupToolItems } from '@fugue/client-core';
import type { PersistedToolStep, ToolGroupPart } from '@fugue/protocol';
import { getMessages, type EffectiveLocale, type Messages } from '../../i18n';
import { ownRecordGet, withOwnRecordValue } from '../../state/helpers/preferences-storage';
import {
  MAX_COLLAPSED_TOOL_OUTPUT_LINES,
  countDiffChanges,
  extractToolFailureReason,
  formatDurationMs,
  getNumberArg,
  getStringArg,
  isToolStepFailed,
  matchesDeniedCommandPattern,
  renderUnifiedDiff,
  shortenHomePath,
  toToolGroupItems,
  truncateToolOutput,
  type TruncatedToolOutput
} from './timeline/formatters';
import {
  ThinkingBlock,
  shouldThinkingBlockAutoOpen,
  type ThinkingBlockProps
} from './timeline/ThinkingBlock';
import { ToolOutputPreview } from './timeline/ToolOutputPreview';
import {
  buildToolStepsSummary,
  describeToolStep,
  type DescribedToolStep
} from './timeline/step-descriptor';

export {
  MAX_COLLAPSED_TOOL_OUTPUT_LINES,
  ThinkingBlock,
  ToolOutputPreview,
  buildToolStepsSummary,
  countDiffChanges,
  describeToolStep,
  extractToolFailureReason,
  formatDurationMs,
  getNumberArg,
  getStringArg,
  matchesDeniedCommandPattern,
  renderUnifiedDiff,
  shouldThinkingBlockAutoOpen,
  shortenHomePath,
  toToolGroupItems,
  truncateToolOutput,
  type DescribedToolStep,
  type ThinkingBlockProps,
  type TruncatedToolOutput
};

export interface ToolTimelineBlockProps {
  steps: readonly PersistedToolStep[];
  locale: EffectiveLocale;
  streaming: boolean;
}

export function shouldToolTimelineAutoOpen(steps: readonly PersistedToolStep[]): boolean {
  return steps.some((step) => step.status === 'running');
}

interface ToolStepRowProps {
  step: PersistedToolStep;
  stepKey: string;
  locale: EffectiveLocale;
  m: Messages;
  isStepOpen: boolean;
  onToggle: (key: string) => void;
}

function ToolStepRow({ step, stepKey, locale, m, isStepOpen, onToggle }: ToolStepRowProps) {
  const desc = describeToolStep(step, m);
  const isFailed = isToolStepFailed(step);
  const isRunning = step.status === 'running';
  const hasDetail = Boolean(step.diffPreview || step.outputPreview);
  const diffStats = step.diffPreview ? countDiffChanges(step.diffPreview) : null;
  const durationMs =
    typeof step.durationMs === 'number'
      ? step.durationMs
      : typeof step.finishedAt === 'number' && step.finishedAt >= step.startedAt
        ? step.finishedAt - step.startedAt
        : undefined;
  const failureReason = isFailed ? extractToolFailureReason(step, m.tools.stepFailed) : undefined;

  return (
    <li
      data-testid="tool-step-row"
      data-tool-status={isFailed ? 'failed' : isRunning ? 'running' : 'completed'}
      className="flex flex-col"
    >
      <button
        type="button"
        disabled={!hasDetail}
        aria-expanded={hasDetail ? isStepOpen : undefined}
        onClick={() => {
          if (hasDetail) {
            onToggle(stepKey);
          }
        }}
        className={`flex min-h-[26px] w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[12.5px] transition-colors ${
          hasDetail ? 'hover:bg-[var(--surface-hover)] cursor-pointer' : 'cursor-default'
        }`}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {isRunning ? (
            <CircleNotch size={13} weight="bold" className="shrink-0 animate-spin text-[var(--accent-ink)]" aria-hidden="true" />
          ) : isFailed ? (
            <XCircle size={13} weight="fill" className="shrink-0 text-[var(--tone-rose)]" aria-hidden="true" />
          ) : (
            <Check size={13} weight="bold" className="shrink-0 text-[var(--tone-emerald)]" aria-hidden="true" />
          )}
          {desc.icon}
          <span className={`shrink-0 ${isFailed ? 'font-medium text-[var(--tone-rose)]' : 'text-[var(--ink-secondary)]'}`}>
            {desc.verb}
          </span>
          {desc.target && (
            <span title={desc.target} className="min-w-0 truncate font-mono text-[12px] text-[var(--ink-primary)]">
              {desc.target}
            </span>
          )}
        </span>

        <span className="flex shrink-0 items-center gap-2 font-mono text-[11px] text-[var(--ink-muted)]">
          {diffStats && (diffStats.additions > 0 || diffStats.deletions > 0) && (
            <span className="inline-flex items-center gap-1">
              <span className="text-[var(--tone-emerald)]">+{diffStats.additions}</span>
              <span className="text-[var(--tone-rose)]">-{diffStats.deletions}</span>
            </span>
          )}
          {!diffStats && desc.metaText && <span>{desc.metaText}</span>}
          {isFailed && <span className="font-sans text-[var(--tone-rose)]">{m.tools.stepFailed}</span>}
          {durationMs !== undefined && !isRunning && <span>{formatDurationMs(durationMs)}</span>}
        </span>
      </button>

      {isFailed && failureReason && (
        <div
          data-testid="tool-failure-reason"
          className="ml-5 mt-0.5 truncate rounded-md bg-[var(--tone-rose-soft)] px-2.5 py-1 font-mono text-[11.5px] text-[var(--tone-rose)]"
        >
          {failureReason}
        </div>
      )}

      {hasDetail && isStepOpen && (
        <ToolOutputPreview
          locale={locale}
          diffPreview={step.diffPreview}
          outputPreview={step.outputPreview}
          noOutputLabel={m.tools.noOutput}
        />
      )}
    </li>
  );
}

interface ToolGroupViewProps {
  group: ToolGroupPart;
  groupSteps: readonly PersistedToolStep[];
  locale: EffectiveLocale;
  m: Messages;
}

function ToolGroupView({ group, groupSteps, locale, m }: ToolGroupViewProps) {
  const isRunning = group.status === 'running';
  const isFailed = group.status === 'failed';
  const defaultOpen = isFailed || isRunning || !group.collapsedByDefault;
  const [open, setOpen] = useState<boolean>(() => defaultOpen);
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    groupSteps.forEach((step, idx) => {
      if (isToolStepFailed(step) && (step.outputPreview || step.diffPreview)) {
        initial[`${step.callId}-${step.startedAt}-${idx}`] = true;
      }
    });
    return initial;
  });
  const userToggledRef = useRef(false);

  useEffect(() => {
    if (userToggledRef.current) {
      return;
    }
    setOpen(defaultOpen);
  }, [defaultOpen]);

  const toggleStep = (key: string) => {
    setExpandedSteps((prev) => withOwnRecordValue(prev, key, !ownRecordGet(prev, key)));
  };

  if (groupSteps.length === 1 && !group.collapsedByDefault) {
    const only = groupSteps[0]!;
    const onlyKey = `${only.callId}-${only.startedAt}-0`;
    return (
      <ul
        data-testid="tool-group"
        data-tool-group-status={group.status}
        data-tool-group-collapsed="false"
        className="flex flex-col"
        role="list"
      >
        <ToolStepRow
          step={only}
          stepKey={onlyKey}
          locale={locale}
          m={m}
          isStepOpen={Boolean(ownRecordGet(expandedSteps, onlyKey))}
          onToggle={toggleStep}
        />
      </ul>
    );
  }

  return (
    <div
      data-testid="tool-group"
      data-tool-group-status={group.status}
      data-tool-group-collapsed={!open ? 'true' : 'false'}
      className="flex flex-col"
    >
      <button
        type="button"
        data-testid="tool-group-toggle"
        aria-expanded={open}
        onClick={() => {
          userToggledRef.current = true;
          setOpen((prev) => !prev);
        }}
        className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer select-none"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? (
            <CaretDown size={11} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          ) : (
            <CaretRight size={11} weight="bold" className="shrink-0 text-[var(--ink-muted)]" aria-hidden="true" />
          )}
          {isRunning ? (
            <CircleNotch size={13} weight="bold" className="shrink-0 animate-spin text-[var(--accent-ink)]" aria-hidden="true" />
          ) : isFailed ? (
            <XCircle size={13} weight="fill" className="shrink-0 text-[var(--tone-rose)]" aria-hidden="true" />
          ) : (
            <Check size={13} weight="bold" className="shrink-0 text-[var(--tone-emerald)]" aria-hidden="true" />
          )}
          <span className="truncate">{group.summary}</span>
        </span>
      </button>

      {open && (
        <ul
          className="mt-0.5 ml-2.5 flex max-h-[260px] flex-col gap-0.5 overflow-y-auto border-l border-[var(--edge-whisper)] pl-2.5"
          role="list"
        >
          {groupSteps.map((step, idx) => {
            const stepKey = `${step.callId}-${step.startedAt}-${idx}`;
            return (
              <ToolStepRow
                key={stepKey}
                step={step}
                stepKey={stepKey}
                locale={locale}
                m={m}
                isStepOpen={Boolean(ownRecordGet(expandedSteps, stepKey))}
                onToggle={toggleStep}
              />
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function ToolTimelineBlock({ steps, locale }: ToolTimelineBlockProps) {
  const m = getMessages(locale);

  const grouped = useMemo(() => {
    const items = toToolGroupItems(steps);
    const stepByTaggedId = new Map<string, PersistedToolStep>();
    steps.forEach((step, idx) => {
      stepByTaggedId.set(`${step.callId}__${idx}`, step);
    });
    const groups = groupToolItems(items, {
      locale: locale === 'zh-CN' ? 'zh' : 'en',
      collapseThreshold: 2
    });
    return groups.map((group) => ({
      group,
      steps: group.items
        .map((item) => stepByTaggedId.get(item.callId))
        .filter((s): s is PersistedToolStep => s !== undefined)
    }));
  }, [locale, steps]);

  if (steps.length === 0) {
    return null;
  }

  return (
    <div data-testid="tool-timeline-block" className="my-0.5 flex flex-col gap-1">
      {grouped.map(({ group, steps: groupSteps }) => (
        <ToolGroupView
          key={group.id}
          group={group}
          groupSteps={groupSteps}
          locale={locale}
          m={m}
        />
      ))}
    </div>
  );
}
