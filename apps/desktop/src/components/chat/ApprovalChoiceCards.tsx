import { useEffect, useState } from 'react';
import {
  ArrowRight,
  ArrowsLeftRight,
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
  ProjectWorkspace
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { ownRecordGet, withOwnRecordValue } from '../../state/helpers/preferences-storage';
import type { PendingToolApproval } from '../../state/workbench-types';
import { resolveInteractionScopedKey } from '../../state/store-helpers';
import {
  deriveApprovalDirectoryScope,
  invokeApprovalDecision,
  resolveApprovalRequesterMeta,
  resolveDockedApprovalSelection,
  sortPendingApprovalsForDock,
  summarizeApprovalCard,
  type ApprovalButtonAction,
  type ApprovalRequesterMeta,
  type DockedApprovalSelection
} from './approvals/approval-helpers';
import {
  PendingChoicesList,
  ResolvedChoicesStrip,
  type PendingChoicesListProps,
  type ResolvedChoicesStripProps
} from './approvals/PendingChoicesDock';
import { matchesDeniedCommandPattern, shortenHomePath } from './timeline/formatters';
import { PeerApprovalPreview } from './approvals/PeerApprovalPreview';

export {
  PendingChoicesList,
  ResolvedChoicesStrip,
  deriveApprovalDirectoryScope,
  invokeApprovalDecision,
  resolveApprovalRequesterMeta,
  resolveDockedApprovalSelection,
  sortPendingApprovalsForDock,
  type ApprovalButtonAction,
  type ApprovalRequesterMeta,
  type DockedApprovalSelection,
  type PendingChoicesListProps,
  type ResolvedChoicesStripProps
};

export interface ApprovalCardsListProps {
  locale: EffectiveLocale;
  approvals: readonly PendingToolApproval[];
  activeAgent: AgentInstanceSummary | null;
  allAgents?: readonly AgentInstanceSummary[];
  projectAgents?: readonly AgentInstanceSummary[];
  projects?: readonly ProjectWorkspace[];
  resolvedPolicy: ExecutionPermissionPolicy;
  defaultDirectoryScope?: string;
  onSelectAgent: (agentId: string) => void;
  onResolveApproval: (
    callIdOrScopedKey: string,
    approved: boolean,
    feedback?: string,
    rememberForSession?: boolean,
    allowDirectoryScope?: string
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
  defaultDirectoryScope,
  onSelectAgent,
  onResolveApproval
}: ApprovalCardsListProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const [queueIndex, setQueueIndex] = useState(0);
  const [feedbackByKey, setFeedbackByKey] = useState<Record<string, string>>({});
  const [argsOpenByKey, setArgsOpenByKey] = useState<Record<string, boolean>>({});
  const [noteOpenByKey, setNoteOpenByKey] = useState<Record<string, boolean>>({});

  const pendingQueue = sortPendingApprovalsForDock(approvals, activeAgent?.agentId);

  useEffect(() => {
    setQueueIndex(0);
  }, [activeAgent?.agentId]);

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
  const feedbackValue = ownRecordGet(feedbackByKey, key) ?? '';
  const argsOpen = Boolean(ownRecordGet(argsOpenByKey, key));
  const noteOpen = Boolean(ownRecordGet(noteOpenByKey, key));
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
  const cardInfo = summarizeApprovalCard(approval.toolName, approval.args, m, locale);
  const isPeerCard = cardInfo.kind === 'peer';
  const matchedPeerAgent =
    isPeerCard && cardInfo.targetAgentId
      ? lookupAgents.find((a) => a.agentId === cardInfo.targetAgentId)
      : undefined;
  const resolvedSourceProject =
    cardInfo.sourceProjectName ??
    projects?.find((proj) => proj.projectId === approval.projectId)?.name;
  const resolvedTargetProject =
    cardInfo.targetProjectName ??
    (matchedPeerAgent
      ? projects?.find((proj) => proj.projectId === matchedPeerAgent.projectId)?.name
      : undefined);
  const resolvedTargetEngine = cardInfo.targetEngineType ?? matchedPeerAgent?.engineType;
  const resolvedTargetName = cardInfo.targetAgentName ?? matchedPeerAgent?.displayName;
  const matchedBlockPattern =
    cardInfo.command !== undefined
      ? matchesDeniedCommandPattern(cardInfo.command, resolvedPolicy.deniedCommandPatterns)
      : undefined;
  const isBlockedFromSessionAllow = Boolean(matchedBlockPattern);
  const resolvedDirectoryScope = deriveApprovalDirectoryScope(
    approval,
    projects,
    defaultDirectoryScope
  );

  return (
    <section data-testid="approval-dock" className="flex flex-col" aria-label={m.approval.title}>
      <article
        key={key}
        data-testid="approval-dock-card"
        data-approval-key={key}
        data-cross-agent={requesterMeta.isCrossAgent ? 'true' : 'false'}
        className="overflow-hidden rounded-2xl border border-[var(--edge-subtle)] bg-[var(--surface-elevated)] shadow-[var(--shadow-composer)]"
      >
        {/* Flat Compact Dock Header */}
        <div className="flex items-center justify-between gap-2.5 px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <div
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${
                isPeerCard
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
              }`}
            >
              {isPeerCard ? (
                <ArrowsLeftRight size={14} weight="regular" aria-hidden="true" />
              ) : cardInfo.kind === 'shell' ? (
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
                  aria-label={locale === 'zh-CN' ? '上一条待确认操作' : 'Previous pending approval'}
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
                  aria-label={locale === 'zh-CN' ? '下一条待确认操作' : 'Next pending approval'}
                  disabled={selection.index >= selection.total - 1}
                  onClick={() => setQueueIndex(Math.min(selection.total - 1, selection.index + 1))}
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

            {!isPeerCard && (
              <button
                type="button"
                aria-expanded={argsOpen}
                onClick={() =>
                  setArgsOpenByKey((prev) => withOwnRecordValue(prev, key, !ownRecordGet(prev, key)))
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
            )}
          </div>
        </div>

        {/* Flat Preview Surface (zero nested borders) */}
        {(isPeerCard || cardInfo.command || cardInfo.filePath || argsOpen) && (
          <div className="flex flex-col gap-1.5 px-3.5 pb-2.5">
            {isPeerCard && (
              <PeerApprovalPreview
                key={key}
                locale={locale}
                sourceProjectName={resolvedSourceProject}
                targetProjectName={resolvedTargetProject}
                targetAgentName={resolvedTargetName}
                targetEngineType={resolvedTargetEngine}
                peerMessage={cardInfo.peerMessage}
              />
            )}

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

        {/* Single-Row Standard 3-Button Action Footer (C07 anti-nag) */}
        <div className="flex flex-col gap-2 bg-[var(--surface-rail)]/65 px-3.5 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="approval-allow-once"
                onClick={() =>
                  invokeApprovalDecision('allow_once', {
                    key,
                    resolvedDirectoryScope,
                    onResolveApproval
                  })
                }
                className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
              >
                {m.approval.allowOnce}
              </button>

              {!isBlockedFromSessionAllow && (
                <button
                  type="button"
                  data-testid="approval-allow-session"
                  data-approval-scope={isPeerCard ? 'session' : 'directory'}
                  data-directory-scope={isPeerCard ? undefined : resolvedDirectoryScope}
                  title={
                    isPeerCard
                      ? zh
                        ? '本次会话内允许该跨项目同伴协作'
                        : 'Allow this cross-project peer action for the current session'
                      : m.approval.directoryGrantedHint(shortenHomePath(resolvedDirectoryScope))
                  }
                  onClick={() =>
                    invokeApprovalDecision(isPeerCard ? 'allow_session' : 'allow_directory', {
                      key,
                      resolvedDirectoryScope,
                      onResolveApproval
                    })
                  }
                  className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                >
                  {isPeerCard
                    ? zh
                      ? '本次会话允许'
                      : 'Allow for this session'
                    : m.approval.allowForDirectory}
                </button>
              )}

              <button
                type="button"
                data-testid="approval-decline"
                onClick={() =>
                  invokeApprovalDecision('decline', {
                    key,
                    resolvedDirectoryScope,
                    feedback: feedbackValue,
                    onResolveApproval
                  })
                }
                className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] transition-colors cursor-pointer"
              >
                {m.approval.denyAction}
              </button>
            </div>

            {!isPeerCard && (
              <button
                type="button"
                aria-expanded={noteOpen}
                onClick={() =>
                  setNoteOpenByKey((prev) => withOwnRecordValue(prev, key, !ownRecordGet(prev, key)))
                }
                className="rounded-md px-2 py-1 text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                {noteOpen ? m.approval.hideNote : m.approval.addNote}
              </button>
            )}
          </div>

          {isBlockedFromSessionAllow && (
            <p className="text-[11.5px] text-[var(--tone-amber)]">{m.approval.blocklistHint}</p>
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
                setFeedbackByKey((prev) => withOwnRecordValue(prev, key, e.target.value))
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  onResolveApproval(key, false, feedbackValue.trim() || undefined, false);
                }
              }}
              className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none"
            />
          )}
        </div>
      </article>
    </section>
  );
}
