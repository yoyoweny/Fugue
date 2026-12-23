import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, GitFork } from '@phosphor-icons/react';
import type {
  AcpAgentDescriptor,
  AgentEngineType,
  AgentInstanceSummary,
  ProviderModelConfigItem
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import type {
  ArtifactPreviewLanguage,
  ChatTurnMessage,
  ResolvedUserChoice,
  TurnVersionGroup
} from '../../state/workbench-types';
import { ResolvedChoicesStrip } from '../chat/ApprovalChoiceCards';
import { ThinkingBlock, ToolTimelineBlock } from '../chat/ToolStepTimeline';
import { MarkdownContent } from '../MarkdownContent';
import { EngineBrandIcon } from '../ui/EngineBrandIcon';
import { PeerCollabCard } from './PeerCollabCard';
import { RetryWithEnginePopover } from './RetryWithEnginePopover';
import {
  SystemMessageRow,
  copyTextToClipboard,
  formatMessageClockTime
} from './SystemMessageRows';
import { UserMessageRow } from './UserMessageRow';

export interface MessageBubbleRowProps {
  msg: ChatTurnMessage;
  locale: EffectiveLocale;
  userTurnIndex?: number;
  assistantModelLabel: string;
  assistantEngineType?: AgentEngineType;
  activeAgentEngineType?: AgentEngineType;
  allAgents?: readonly AgentInstanceSummary[];
  showAttributionHeader?: boolean;
  isLatestAssistant: boolean;
  isActivelyThinking: boolean;
  canFork: boolean;
  canRewind: boolean;
  isActionBusy: boolean;
  defaultExpandThinking: boolean;
  canRetryError: boolean;
  retryPrompt?: string;
  resolvedChoices?: readonly ResolvedUserChoice[];
  acpAgents?: readonly AcpAgentDescriptor[];
  enabledModels?: readonly ProviderModelConfigItem[];
  versionGroup?: TurnVersionGroup;
  versionKey?: string;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
  onPreviewArtifact?: (lang: ArtifactPreviewLanguage, code: string) => void;
  onOpenLightbox?: (src: string, alt: string) => void;
  onOpenSettings: () => void;
  onRetryError: (errorMsgId: string, prompt: string) => void;
  onJumpToPeerAgent?: (peerAgentId: string) => void;
  onRetryWithEngine?: (
    assistantMessageId: string,
    targetEngineType: AgentEngineType,
    targetModelId: string,
    targetProviderId?: string
  ) => void;
  onSelectTurnVersion?: (versionKey: string, nextIndex: number) => void;
  onForkFromMessage: (
    messageId: string,
    meta?: { lastMessageId?: string; runId?: string }
  ) => void;
  onRewindToMessage: (messageId: string, hasCheckpoint?: boolean) => void;
}

export const MessageBubbleRow = memo(function MessageBubbleRow(props: MessageBubbleRowProps) {
  const {
    msg,
    locale,
    userTurnIndex,
    assistantModelLabel,
    assistantEngineType,
    activeAgentEngineType,
    allAgents,
    showAttributionHeader = true,
    isLatestAssistant,
    isActivelyThinking,
    canFork,
    canRewind,
    isActionBusy,
    defaultExpandThinking,
    canRetryError,
    retryPrompt,
    resolvedChoices,
    acpAgents,
    enabledModels,
    versionGroup,
    versionKey,
    onOpenCitation,
    onPreviewArtifact,
    onOpenLightbox,
    onOpenSettings,
    onRetryError,
    onJumpToPeerAgent,
    onRetryWithEngine,
    onSelectTurnVersion,
    onForkFromMessage,
    onRewindToMessage
  } = props;

  const m = getMessages(locale);
  const settledClass = msg.streaming ? '' : 'fg-msg-row-settled';
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const handleCopyMessage = useCallback(async () => {
    const ok = await copyTextToClipboard(msg.text);
    if (!ok) {
      return;
    }
    setCopied(true);
    if (copiedTimerRef.current !== null) {
      clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = setTimeout(() => {
      copiedTimerRef.current = null;
      setCopied(false);
    }, 1_800);
  }, [msg.text]);

  const timeLabel = formatMessageClockTime(msg.createdAt);

  if (
    msg.kind === 'error' ||
    msg.kind === 'aborted' ||
    msg.kind === 'bridge_fallback' ||
    msg.fallbackNotice
  ) {
    return (
      <SystemMessageRow
        msg={msg}
        locale={locale}
        m={m}
        settledClass={settledClass}
        canRetryError={canRetryError}
        retryPrompt={retryPrompt}
        onOpenSettings={onOpenSettings}
        onRetryError={onRetryError}
      />
    );
  }

  if (msg.role === 'user') {
    return (
      <UserMessageRow
        msg={msg}
        locale={locale}
        m={m}
        userTurnIndex={userTurnIndex}
        activeAgentEngineType={activeAgentEngineType}
        allAgents={allAgents}
        settledClass={settledClass}
        timeLabel={timeLabel}
        copied={copied}
        canRewind={canRewind}
        isActionBusy={isActionBusy}
        onCopy={() => void handleCopyMessage()}
        onJumpToPeerAgent={onJumpToPeerAgent}
        onOpenCitation={onOpenCitation}
        onOpenLightbox={onOpenLightbox}
        onRewindToMessage={onRewindToMessage}
      />
    );
  }

  const activeSnapshot =
    versionGroup && versionGroup.activeIndex < versionGroup.versions.length
      ? versionGroup.versions[versionGroup.activeIndex]
      : undefined;
  const displayedText = activeSnapshot ? activeSnapshot.text : msg.text;
  const displayedThinking = activeSnapshot ? activeSnapshot.thinking : msg.thinking;
  const displayedToolSteps = activeSnapshot ? activeSnapshot.toolSteps : msg.toolSteps;
  const peerSteps = (displayedToolSteps ?? []).filter((step) => Boolean(step.peerHandoff));
  const regularToolSteps = (displayedToolSteps ?? []).filter((step) => !step.peerHandoff);
  const standaloneHandoff =
    peerSteps.length === 0 && msg.peerHandoff && msg.peerHandoff.direction === 'outgoing'
      ? msg.peerHandoff
      : undefined;

  const zh = locale === 'zh-CN';
  const showRetryFailedBar = Boolean(
    !activeSnapshot &&
      !msg.streaming &&
      msg.errorDetail &&
      displayedText.length === 0 &&
      versionGroup &&
      versionKey &&
      versionGroup.versions.length > 0
  );
  const showRetryCancelNote = Boolean(!activeSnapshot && !msg.streaming && msg.retryCancelNote);
  const assistantCopyLabel = copied ? m.chat.copiedMessage : m.chat.copyMessage;

  return (
    <article className={`group/msg flex flex-col gap-2 ${settledClass}`}>
      {(showAttributionHeader || msg.streaming) && (
        <div
          data-testid={showAttributionHeader ? 'assistant-attribution-header' : undefined}
          className="flex items-center gap-2 text-[12px] text-[var(--ink-muted)]"
        >
          {showAttributionHeader && (
            <span className="inline-flex items-center gap-1.5">
              <EngineBrandIcon
                engine={assistantEngineType ?? msg.originEngineType ?? msg.modelId}
                size={14}
                className="shrink-0 text-[var(--ink-secondary)]"
              />
              <span className="font-medium text-[var(--ink-secondary)]">{assistantModelLabel}</span>
            </span>
          )}
          {!msg.streaming && showAttributionHeader && timeLabel && (
            <span className="text-[11px] tabular-nums text-[var(--ink-muted)] opacity-80">
              {timeLabel}
            </span>
          )}
          {msg.streaming && (
            <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--accent-ink)]">
              <span className="fg-dot-pulse" data-tone="emerald" aria-hidden="true" />
              <span>{m.chat.streaming}</span>
            </span>
          )}
        </div>
      )}

      {displayedThinking && (
        <ThinkingBlock
          thinking={displayedThinking}
          hasText={displayedText.trim().length > 0}
          streaming={Boolean(msg.streaming)}
          hasToolSteps={Boolean(displayedToolSteps && displayedToolSteps.length > 0)}
          isActivelyThinking={isActivelyThinking}
          defaultExpanded={defaultExpandThinking}
          locale={locale}
        />
      )}

      {peerSteps.map((step) =>
        step.peerHandoff ? (
          <PeerCollabCard
            key={step.callId}
            locale={locale}
            handoff={step.peerHandoff}
            toolStep={step}
            onJumpToPeerAgent={onJumpToPeerAgent}
            onOpenCitation={onOpenCitation}
            copyLabel={m.common.copy}
            copiedLabel={m.common.copied}
          />
        ) : null
      )}

      {standaloneHandoff && (
        <PeerCollabCard
          locale={locale}
          handoff={standaloneHandoff}
          onJumpToPeerAgent={onJumpToPeerAgent}
          onOpenCitation={onOpenCitation}
          copyLabel={m.common.copy}
          copiedLabel={m.common.copied}
        />
      )}

      {regularToolSteps.length > 0 && (
        <ToolTimelineBlock
          steps={regularToolSteps}
          locale={locale}
          streaming={Boolean(msg.streaming)}
        />
      )}

      {resolvedChoices && resolvedChoices.length > 0 && (
        <ResolvedChoicesStrip locale={locale} choices={resolvedChoices} />
      )}

      {showRetryFailedBar && versionGroup && versionKey && (
        <div
          role="alert"
          data-testid="retry-failed-recovery-bar"
          className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--surface-rail)] px-3 py-2 text-[12.5px] ring-1 ring-inset ring-[var(--edge-whisper)]"
        >
          <span className="min-w-0 flex-1 truncate text-[var(--tone-rose)]">
            {msg.errorDetail}
          </span>
          {onSelectTurnVersion && (
            <button
              type="button"
              data-testid="retry-back-to-prev-btn"
              onClick={() => onSelectTurnVersion(versionKey, 0)}
              className="shrink-0 rounded-md bg-[var(--surface-field)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
            >
              {zh
                ? `回到原回复 (1/${versionGroup.versions.length + 1})`
                : `Back to reply (1/${versionGroup.versions.length + 1})`}
            </button>
          )}
          {onRetryWithEngine && msg.retryFailedTarget && (
            <button
              type="button"
              data-testid="retry-again-btn"
              onClick={() =>
                onRetryWithEngine(
                  msg.id,
                  msg.retryFailedTarget!.engineType,
                  msg.retryFailedTarget!.modelId,
                  msg.retryFailedTarget!.providerId
                )
              }
              className="shrink-0 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
            >
              {zh ? '重试' : 'Retry'}
            </button>
          )}
        </div>
      )}

      {displayedText.length > 0 && (
        <div
          data-assistant-selectable-body="true"
          data-assistant-msg-id={msg.id}
          data-assistant-last-msg-id={msg.lastMessageId ?? ''}
          data-assistant-run-id={msg.runId ?? ''}
        >
          <MarkdownContent
            text={displayedText}
            onOpenCitation={onOpenCitation}
            onPreviewArtifact={onPreviewArtifact}
            previewArtifactLabel={locale === 'zh-CN' ? '在画布中预览 ↗' : 'Preview in Canvas ↗'}
            copyLabel={m.common.copy}
            copiedLabel={m.common.copied}
          />
        </div>
      )}

      {showRetryCancelNote && (
        <div
          role="status"
          data-testid="retry-cancel-note"
          className="text-[11.5px] text-[var(--ink-muted)] select-none"
        >
          {zh ? '已取消重试，已保留原回复' : 'Retry canceled · kept previous reply'}
        </div>
      )}

      {!msg.streaming && (
        <div
          data-testid="assistant-msg-actions"
          className={`mt-1.5 flex h-7 items-center gap-1 transition-opacity duration-150 ${
            isLatestAssistant || (versionGroup && versionGroup.versions.length > 0)
              ? 'opacity-80 hover:opacity-100 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100'
              : 'opacity-0 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100'
          }`}
        >
          {displayedText.length > 0 && (
            <button
              type="button"
              aria-label={assistantCopyLabel}
              title={assistantCopyLabel}
              onClick={() => void handleCopyMessage()}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
            >
              {copied ? (
                <Check size={14} weight="bold" className="text-[var(--tone-emerald)]" aria-hidden="true" />
              ) : (
                <Copy size={14} weight="regular" aria-hidden="true" />
              )}
            </button>
          )}
          {onRetryWithEngine && (
            <RetryWithEnginePopover
              locale={locale}
              disabled={isActionBusy}
              acpAgents={acpAgents}
              enabledModels={enabledModels}
              currentEngineType={assistantEngineType ?? (msg.originEngineType as AgentEngineType | undefined)}
              currentModelId={msg.modelId}
              versionGroup={versionGroup}
              versionKey={versionKey}
              onRetryWithEngine={(engineType, modelId, providerId) =>
                onRetryWithEngine(msg.id, engineType, modelId, providerId)
              }
              onSelectTurnVersion={onSelectTurnVersion}
            />
          )}
          {canFork && (
            <button
              type="button"
              disabled={isActionBusy}
              aria-label={m.chat.forkFromHere}
              title={m.chat.forkFromHere}
              onClick={() =>
                onForkFromMessage(msg.lastMessageId ?? msg.id, {
                  lastMessageId: msg.lastMessageId,
                  runId: msg.runId
                })
              }
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <GitFork size={14} weight="regular" aria-hidden="true" />
            </button>
          )}
          <span className="ml-1 text-[11.5px] tabular-nums text-[var(--ink-muted)]">
            {timeLabel}
          </span>
        </div>
      )}
    </article>
  );
});
