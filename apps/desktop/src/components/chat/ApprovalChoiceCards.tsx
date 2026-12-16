import { useState } from 'react';
import {
  CaretDown,
  CaretRight,
  FileCode,
  ShieldWarning,
  Terminal
} from '@phosphor-icons/react';
import type {
  AgentInstanceSummary,
  ExecutionPermissionPolicy,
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
  projectAgents: readonly AgentInstanceSummary[];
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
  projectAgents,
  resolvedPolicy,
  onSelectAgent,
  onResolveApproval
}: ApprovalCardsListProps) {
  const m = getMessages(locale);
  const [feedbackByKey, setFeedbackByKey] = useState<Record<string, string>>({});
  const [argsOpenByKey, setArgsOpenByKey] = useState<Record<string, boolean>>({});
  const [noteOpenByKey, setNoteOpenByKey] = useState<Record<string, boolean>>({});

  if (approvals.length === 0) {
    return null;
  }

  return (
    <section className="mt-6 flex flex-col gap-3" aria-label={m.approval.title}>
      {approvals.map((approval) => {
        const key = resolveInteractionScopedKey(approval);
        const feedbackId = `approval-feedback-${key}`;
        const feedbackValue = feedbackByKey[key] ?? '';
        const argsOpen = Boolean(argsOpenByKey[key]);
        const noteOpen = Boolean(noteOpenByKey[key]);
        const isCrossAgent = Boolean(activeAgent && approval.agentId !== activeAgent.agentId);
        const requester =
          projectAgents.find((a) => a.agentId === approval.agentId)?.displayName ??
          approval.agentId;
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
          <article
            key={key}
            className="overflow-hidden rounded-2xl bg-[var(--surface-elevated)] ring-1 ring-inset ring-[var(--tone-amber-ring)] shadow-[var(--shadow-composer)]"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]">
                  {cardInfo.kind === 'shell' ? (
                    <Terminal size={15} weight="regular" aria-hidden="true" />
                  ) : cardInfo.kind === 'file' ? (
                    <FileCode size={15} weight="regular" aria-hidden="true" />
                  ) : (
                    <ShieldWarning size={15} weight="regular" aria-hidden="true" />
                  )}
                </div>
                <div className="min-w-0 flex flex-col">
                  <span className="truncate text-[13.5px] font-medium text-[var(--ink-primary)]">
                    {cardInfo.title}
                  </span>
                  {isCrossAgent && (
                    <span className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-muted)]">
                      <span className="truncate">{m.approval.requestedBy(requester)}</span>
                      <button
                        type="button"
                        onClick={() => onSelectAgent(approval.agentId)}
                        className="shrink-0 font-medium text-[var(--accent-ink)] hover:underline cursor-pointer"
                      >
                        {m.approval.switchToAgent}
                      </button>
                    </span>
                  )}
                </div>
              </div>

              <button
                type="button"
                aria-expanded={argsOpen}
                onClick={() =>
                  setArgsOpenByKey((prev) => ({
                    ...prev,
                    [key]: !prev[key]
                  }))
                }
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[12px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                {argsOpen ? (
                  <CaretDown size={11} weight="bold" aria-hidden="true" />
                ) : (
                  <CaretRight size={11} weight="bold" aria-hidden="true" />
                )}
                <span>{m.approval.argsToggle}</span>
              </button>
            </div>

            {/* Preview */}
            {(cardInfo.command || cardInfo.filePath || argsOpen) && (
              <div className="flex flex-col gap-2 px-4 pb-3">
                {cardInfo.command && (
                  <div className="max-h-[160px] overflow-auto rounded-xl bg-[var(--surface-code)] px-3.5 py-2.5 font-mono text-[12.5px] text-[var(--ink-primary)]">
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
                  <div className="rounded-xl bg-[var(--surface-code)] px-3.5 py-2 font-mono text-[12px] text-[var(--ink-secondary)]">
                    {cardInfo.filePath}
                  </div>
                )}

                {argsOpen && (
                  <pre className="max-h-[200px] overflow-auto rounded-xl bg-[var(--surface-code)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
                    {JSON.stringify(approval.args, null, 2)}
                  </pre>
                )}
              </div>
            )}

            {/* Action Footer */}
            <div className="flex flex-col gap-2 bg-[var(--surface-rail)]/65 px-4 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onResolveApproval(key, true, undefined, false)}
                    className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
                  >
                    {m.approval.allowOnce}
                  </button>

                  {!isBlockedFromSessionAllow && (
                    <button
                      type="button"
                      onClick={() => onResolveApproval(key, true, undefined, true)}
                      className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
                    >
                      {m.approval.alwaysAllowSession}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      onResolveApproval(
                        key,
                        false,
                        feedbackValue.trim() || undefined,
                        false
                      )
                    }
                    className="rounded-lg px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] transition-colors cursor-pointer"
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
                  className="rounded-md px-2 py-1 text-[12px] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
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
                  className="w-full rounded-lg bg-[var(--surface-elevated)] px-3 py-1.5 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] ring-1 ring-inset ring-[var(--edge-subtle)] focus:outline-none focus:ring-[var(--accent-focus-ring)]"
                />
              )}
            </div>
          </article>
        );
      })}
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
  if (choices.length === 0) {
    return null;
  }
  return (
    <section className="mt-6 flex flex-col gap-3" aria-label={m.choice.regionLabel}>
      {choices.map((choice) => {
        const key = resolveInteractionScopedKey(choice);
        return (
          <ChoiceCard
            key={key}
            locale={locale}
            choice={choice}
            onSubmit={(_callId, answer) => onSubmitChoice(key, answer)}
          />
        );
      })}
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
