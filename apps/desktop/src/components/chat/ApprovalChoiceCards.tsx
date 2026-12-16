import { useEffect, useState } from 'react';
import {
  ArrowRight,
  CaretDown,
  CaretLeft,
  CaretRight,
  FileCode,
  ShieldWarning,
  Terminal
} from '@phosphor-icons/react';
import type {
  AgentInstanceSummary,
  ExecutionPermissionPolicy,
  ProjectWorkspace,
  UserChoiceAnswer
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale, type Messages } from '../../i18n';
import type {
  PendingToolApproval,
  PendingUserChoice,
  ResolvedUserChoice
} from '../../state/demo-data';
import { resolveInteractionScopedKey } from '../../state/store-helpers';
import { ChoiceCard, ResolvedChoicePill } from '../ChoiceCard';
import {
  getStringArg,
  matchesDeniedCommandPattern,
  shortenHomePath
} from './ToolStepTimeline';

/**
 * Sort all pending tool approvals across the workspace for the sticky composer dock:
 * 1) Active agent's pending approvals come first so the current conversation stays primary.
 * 2) Background agents across all projects follow in FIFO (`requestedAt` ascending) order.
 */
export function sortPendingApprovalsForDock(
  approvals: readonly PendingToolApproval[],
  activeAgentId?: string | null
): PendingToolApproval[] {
  const pending = approvals.filter((item) => item.status === 'pending');
  if (pending.length <= 1) {
    return pending;
  }
  return [...pending].sort((a, b) => {
    const aIsActive = Boolean(activeAgentId && a.agentId === activeAgentId);
    const bIsActive = Boolean(activeAgentId && b.agentId === activeAgentId);
    if (aIsActive !== bIsActive) {
      return aIsActive ? -1 : 1;
    }
    if (a.requestedAt !== b.requestedAt) {
      return a.requestedAt - b.requestedAt;
    }
    return resolveInteractionScopedKey(a).localeCompare(resolveInteractionScopedKey(b));
  });
}

export interface DockedApprovalSelection {
  current: PendingToolApproval | null;
  index: number;
  total: number;
}

/**
 * Clamp the active queue pager index safely whenever pending approvals arrive or resolve.
 */
export function resolveDockedApprovalSelection(
  approvals: readonly PendingToolApproval[],
  requestedIndex: number
): DockedApprovalSelection {
  const total = approvals.length;
  if (total === 0) {
    return { current: null, index: 0, total: 0 };
  }
  const normalized = Number.isFinite(requestedIndex) ? Math.trunc(requestedIndex) : 0;
  const index = Math.max(0, Math.min(total - 1, normalized));
  return {
    current: approvals[index] ?? null,
    index,
    total
  };
}

export interface ApprovalRequesterMeta {
  isCrossAgent: boolean;
  agentName: string;
  projectName?: string;
}

/**
 * Resolve cross-agent attribution (agent display name + optional project name)
 * so background requests from other conversations/projects are unmistakably labeled.
 */
export function resolveApprovalRequesterMeta(
  approval: PendingToolApproval,
  activeAgent: AgentInstanceSummary | null,
  agents: readonly AgentInstanceSummary[],
  projects?: readonly ProjectWorkspace[]
): ApprovalRequesterMeta {
  const isCrossAgent = !activeAgent || approval.agentId !== activeAgent.agentId;
  const agent = agents.find((item) => item.agentId === approval.agentId);
  const agentName = agent?.displayName ?? approval.agentId;
  const isDifferentProject = !activeAgent || approval.projectId !== activeAgent.projectId;
  const projectName =
    isCrossAgent && isDifferentProject
      ? projects?.find((proj) => proj.projectId === approval.projectId)?.name
      : undefined;
  return {
    isCrossAgent,
    agentName,
    ...(projectName ? { projectName } : {})
  };
}

function summarizeApprovalCard(
  toolName: string,
  args: Record<string, unknown>,
  m: Messages
): {
  kind: 'shell' | 'file' | 'generic';
  title: string;
  command?: string;
  cwd?: string;
  filePath?: string;
} {
  const command = getStringArg(args, 'command');
  const cwd = getStringArg(args, 'cwd');
  const filePath = getStringArg(args, 'path') ?? getStringArg(args, 'filePath');

  if (toolName === 'run_shell' || command) {
    return {
      kind: 'shell',
      title: m.approval.runCommandTitle,
      command,
      cwd
    };
  }
  if (toolName === 'edit_file' || toolName.includes('edit')) {
    return {
      kind: 'file',
      title: m.approval.editFileTitle,
      filePath
    };
  }
  if (toolName === 'write_file' || toolName.includes('write')) {
    return {
      kind: 'file',
      title: m.approval.writeFileTitle,
      filePath
    };
  }
  return {
    kind: 'generic',
    title: m.approval.genericActionTitle(toolName),
    filePath
  };
}

export interface ApprovalCardsListProps {
  locale: EffectiveLocale;
  approvals: readonly PendingToolApproval[];
  activeAgent: AgentInstanceSummary | null;
  allAgents?: readonly AgentInstanceSummary[];
  projectAgents?: readonly AgentInstanceSummary[];
  projects?: readonly ProjectWorkspace[];
  resolvedPolicy: ExecutionPermissionPolicy;
  onSelectAgent: (agentId: string) => void;
  onResolveApproval: (
    callIdOrScopedKey: string,
    approved: boolean,
    feedback?: string,
    rememberForSession?: boolean
  ) => void;
}

export function ApprovalCardsList({
  locale,
  approvals,
  activeAgent,
  allAgents,
  projectAgents = [],
  projects,
  resolvedPolicy,
  onSelectAgent,
  onResolveApproval
}: ApprovalCardsListProps) {
  const m = getMessages(locale);
  const [queueIndex, setQueueIndex] = useState(0);
  const [feedbackByKey, setFeedbackByKey] = useState<Record<string, string>>({});
  const [argsOpenByKey, setArgsOpenByKey] = useState<Record<string, boolean>>({});
  const [noteOpenByKey, setNoteOpenByKey] = useState<Record<string, boolean>>({});

  const pendingQueue = sortPendingApprovalsForDock(approvals, activeAgent?.agentId);

  // Snap back to the highest-priority item whenever the user switches active conversations.
  useEffect(() => {
    setQueueIndex(0);
  }, [activeAgent?.agentId]);

  // Keep queueIndex clamped when items resolve so a later arrival never jumps unexpectedly.
  useEffect(() => {
    setQueueIndex((prev) => {
      if (pendingQueue.length === 0) {
        return 0;
      }
      return Math.min(prev, pendingQueue.length - 1);
    });
  }, [pendingQueue.length]);

  const selection = resolveDockedApprovalSelection(pendingQueue, queueIndex);
  const approval = selection.current;

  if (!approval) {
    return null;
  }

  const key = resolveInteractionScopedKey(approval);
  const feedbackId = `approval-feedback-${key}`;
  const feedbackValue = feedbackByKey[key] ?? '';
  const argsOpen = Boolean(argsOpenByKey[key]);
  const noteOpen = Boolean(noteOpenByKey[key]);
  const lookupAgents = allAgents && allAgents.length > 0 ? allAgents : projectAgents;
  const requesterMeta = resolveApprovalRequesterMeta(
    approval,
    activeAgent,
    lookupAgents,
    projects
  );
  const requesterBadgeLabel = requesterMeta.projectName
    ? `${requesterMeta.projectName} · ${requesterMeta.agentName}`
    : requesterMeta.agentName;
  const cardInfo = summarizeApprovalCard(approval.toolName, approval.args, m);
  const matchedBlockPattern =
    cardInfo.command !== undefined
      ? matchesDeniedCommandPattern(
          cardInfo.command,
          resolvedPolicy.deniedCommandPatterns
        )
      : undefined;
  const isBlockedFromSessionAllow = Boolean(matchedBlockPattern);

  return (
    <section
      data-testid="approval-dock"
      className="flex flex-col"
      aria-label={m.approval.title}
    >
      <article
        key={key}
        data-testid="approval-dock-card"
        data-approval-key={key}
        data-cross-agent={requesterMeta.isCrossAgent ? 'true' : 'false'}
        className="overflow-hidden rounded-2xl bg-[var(--surface-elevated)] ring-1 ring-inset ring-[var(--tone-amber-ring)] shadow-[var(--shadow-composer)]"
      >
        {/* Compact Dock Header */}
        <div className="flex items-center justify-between gap-2.5 px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]">
              {cardInfo.kind === 'shell' ? (
                <Terminal size={14} weight="regular" aria-hidden="true" />
              ) : cardInfo.kind === 'file' ? (
                <FileCode size={14} weight="regular" aria-hidden="true" />
              ) : (
                <ShieldWarning size={14} weight="regular" aria-hidden="true" />
              )}
            </div>

            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                {cardInfo.title}
              </span>
              {requesterMeta.isCrossAgent && (
                <span
                  data-testid="approval-requester-badge"
                  title={m.approval.requestedBy(requesterBadgeLabel)}
                  className="max-w-[240px] truncate rounded-md bg-[var(--tone-amber-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--tone-amber)]"
                >
                  {requesterBadgeLabel}
                </span>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {selection.total > 1 && (
              <div
                data-testid="approval-queue-pager"
                className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--surface-rail)] px-1 py-0.5 text-[11px] tabular-nums text-[var(--ink-secondary)]"
              >
                <button
                  type="button"
                  data-testid="approval-queue-prev"
                  aria-label={
                    locale === 'zh-CN' ? '上一条待确认操作' : 'Previous pending approval'
                  }
                  disabled={selection.index <= 0}
                  onClick={() => setQueueIndex(Math.max(0, selection.index - 1))}
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <CaretLeft size={11} weight="bold" aria-hidden="true" />
                </button>
                <span
                  data-testid="approval-queue-position"
                  className="px-1 font-mono text-[11px] text-[var(--ink-primary)]"
                >
                  {selection.index + 1} / {selection.total}
                </span>
                <button
                  type="button"
                  data-testid="approval-queue-next"
                  aria-label={
                    locale === 'zh-CN' ? '下一条待确认操作' : 'Next pending approval'
                  }
                  disabled={selection.index >= selection.total - 1}
                  onClick={() =>
                    setQueueIndex(Math.min(selection.total - 1, selection.index + 1))
                  }
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <CaretRight size={11} weight="bold" aria-hidden="true" />
                </button>
              </div>
            )}

            {requesterMeta.isCrossAgent && (
              <button
                type="button"
                data-testid="approval-switch-agent"
                onClick={() => onSelectAgent(approval.agentId)}
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--accent-ink)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
              >
                <span>{m.approval.switchToAgent}</span>
                <ArrowRight size={11} weight="bold" aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              aria-expanded={argsOpen}
              onClick={() =>
                setArgsOpenByKey((prev) => ({
                  ...prev,
                  [key]: !prev[key]
                }))
              }
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              {argsOpen ? (
                <CaretDown size={11} weight="bold" aria-hidden="true" />
              ) : (
                <CaretRight size={11} weight="bold" aria-hidden="true" />
              )}
              <span>{m.approval.argsToggle}</span>
            </button>
          </div>
        </div>

        {/* Compact Preview Surface (flat tone shift, zero nested borders) */}
        {(cardInfo.command || cardInfo.filePath || argsOpen) && (
          <div className="flex flex-col gap-1.5 px-3.5 pb-2.5">
            {cardInfo.command && (
              <div className="max-h-[88px] overflow-auto rounded-xl bg-[var(--surface-code)] px-3 py-2 font-mono text-[12px] leading-relaxed text-[var(--ink-primary)]">
                <pre className="whitespace-pre-wrap break-all">
                  <span className="select-none text-[var(--ink-muted)]">$ </span>
                  {cardInfo.command}
                </pre>
                {cardInfo.cwd && (
                  <div className="mt-1 text-[11px] text-[var(--ink-muted)]">
                    cwd: {shortenHomePath(cardInfo.cwd)}
                  </div>
                )}
              </div>
            )}

            {!cardInfo.command && cardInfo.filePath && (
              <div
                title={cardInfo.filePath}
                className="truncate rounded-xl bg-[var(--surface-code)] px-3 py-1.5 font-mono text-[12px] text-[var(--ink-secondary)]"
              >
                {cardInfo.filePath}
              </div>
            )}

            {argsOpen && (
              <pre className="max-h-[140px] overflow-auto rounded-xl bg-[var(--surface-code)] p-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                {JSON.stringify(approval.args, null, 2)}
              </pre>
            )}
          </div>
        )}

        {/* Single-Row Action Footer */}
        <div className="flex flex-col gap-2 bg-[var(--surface-rail)]/65 px-3.5 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="approval-allow-once"
                onClick={() => onResolveApproval(key, true, undefined, false)}
                className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
              >
                {m.approval.allowOnce}
              </button>

              {!isBlockedFromSessionAllow && (
                <button
                  type="button"
                  data-testid="approval-allow-session"
                  onClick={() => onResolveApproval(key, true, undefined, true)}
                  className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                >
                  {m.approval.alwaysAllowSession}
                </button>
              )}

              <button
                type="button"
                data-testid="approval-decline"
                onClick={() =>
                  onResolveApproval(
                    key,
                    false,
                    feedbackValue.trim() || undefined,
                    false
                  )
                }
                className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] transition-colors cursor-pointer"
              >
                {m.approval.decline}
              </button>
            </div>

            <button
              type="button"
              aria-expanded={noteOpen}
              onClick={() =>
                setNoteOpenByKey((prev) => ({
                  ...prev,
                  [key]: !prev[key]
                }))
              }
              className="rounded-md px-2 py-1 text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              {noteOpen ? m.approval.hideNote : m.approval.addNote}
            </button>
          </div>

          {isBlockedFromSessionAllow && (
            <p className="text-[11.5px] text-[var(--tone-amber)]">
              {m.approval.blocklistHint}
            </p>
          )}

          {noteOpen && (
            <input
              id={feedbackId}
              type="text"
              autoFocus
              aria-label={m.approval.notePlaceholder}
              placeholder={m.approval.notePlaceholder}
              value={feedbackValue}
              onChange={(e) =>
                setFeedbackByKey((prev) => ({
                  ...prev,
                  [key]: e.target.value
                }))
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  onResolveApproval(
                    key,
                    false,
                    feedbackValue.trim() || undefined,
                    false
                  );
                }
              }}
              className="w-full rounded-lg bg-[var(--surface-elevated)] px-3 py-1.5 text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] ring-1 ring-inset ring-[var(--edge-subtle)] focus:outline-none focus:ring-[var(--accent-focus-ring)]"
            />
          )}
        </div>
      </article>
    </section>
  );
}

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
