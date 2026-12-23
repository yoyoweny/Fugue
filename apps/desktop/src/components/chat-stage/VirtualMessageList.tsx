import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react';
import type {
  AcpAgentDescriptor,
  AgentEngineType,
  AgentInstanceSummary,
  ModelProfile,
  ProviderModelConfigItem
} from '@fugue/protocol';
import type { EffectiveLocale } from '../../i18n';
import type {
  ArtifactPreviewLanguage,
  ChatTurnMessage,
  ResolvedUserChoice,
  TurnVersionGroup
} from '../../state/workbench-types';
import { ownRecordGet } from '../../state/helpers/preferences-storage';
import { buildTurnVersionKey } from '../../state/slices/quiet-power-ops';
import { EngineBrandIcon } from '../ui/EngineBrandIcon';
import { computeThreadHandoffDisplay } from './handoff-display';
import { MessageBubbleRow } from './MessageBubbleRow';
import { resolveAssistantDisplayName } from './model-selector-helpers';
import {
  DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
  ESTIMATED_MESSAGE_ROW_HEIGHT,
  VIRTUAL_OVERSCAN_COUNT,
  VIRTUAL_ROW_GAP,
  computeVirtualMessageRange,
  estimateMessageHeight,
  type VirtualRangeResult
} from './virtual-range';

export {
  DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
  ESTIMATED_MESSAGE_ROW_HEIGHT,
  VIRTUAL_OVERSCAN_COUNT,
  computeVirtualMessageRange,
  estimateMessageHeight,
  type VirtualRangeResult
};

export interface VirtualMessageListProps {
  conversationKey: string;
  messages: readonly ChatTurnMessage[];
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  locale: EffectiveLocale;
  activeAgentEngineType?: AgentEngineType;
  activeAgentModelId?: string;
  allAgents?: readonly AgentInstanceSummary[];
  enabledModels: readonly ProviderModelConfigItem[];
  models: readonly ModelProfile[];
  acpAgents?: readonly AcpAgentDescriptor[];
  userTurnIndexByMsgId: ReadonlyMap<string, number>;
  resolvedChoicesByMsgId: ReadonlyMap<string, readonly ResolvedUserChoice[]>;
  isActivelyThinking: boolean;
  canForkAny: boolean;
  canRewindAny: boolean;
  busyMsgActionId: string | null;
  defaultExpandThinking: boolean;
  isComposerLocked: boolean;
  latestErrorMsgId?: string;
  lastUserPrompt?: string;
  turnVersionsByKey?: Readonly<Record<string, TurnVersionGroup>>;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
  onPreviewArtifact?: (lang: ArtifactPreviewLanguage, code: string) => void;
  onOpenLightbox: (src: string, alt: string) => void;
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

export function VirtualMessageList({
  conversationKey,
  messages,
  scrollContainerRef,
  locale,
  activeAgentEngineType,
  activeAgentModelId,
  allAgents,
  enabledModels,
  models,
  acpAgents,
  userTurnIndexByMsgId,
  resolvedChoicesByMsgId,
  isActivelyThinking,
  canForkAny,
  canRewindAny,
  busyMsgActionId,
  defaultExpandThinking,
  isComposerLocked,
  latestErrorMsgId,
  lastUserPrompt,
  turnVersionsByKey,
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
}: VirtualMessageListProps) {
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const [measureVersion, setMeasureVersion] = useState(0);
  const [scrollMetrics, setScrollMetrics] = useState<{
    scrollTop: number;
    viewportHeight: number;
    measured: boolean;
  }>({
    scrollTop: 0,
    viewportHeight: DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
    measured: false
  });

  useEffect(() => {
    measuredHeightsRef.current.clear();
    setScrollMetrics({
      scrollTop: 0,
      viewportHeight: scrollContainerRef.current?.clientHeight || DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
      measured: false
    });
  }, [conversationKey, scrollContainerRef]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    let rafId: number | null = null;
    const sync = () => {
      rafId = null;
      const nextTop = container.scrollTop;
      const nextHeight = container.clientHeight || DEFAULT_VIRTUAL_VIEWPORT_HEIGHT;
      setScrollMetrics((prev) =>
        prev.measured &&
        Math.abs(prev.scrollTop - nextTop) < 8 &&
        Math.abs(prev.viewportHeight - nextHeight) < 8
          ? prev
          : { scrollTop: nextTop, viewportHeight: nextHeight, measured: true }
      );
    };
    const onScroll = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(sync);
      }
    };
    sync();
    container.addEventListener('scroll', onScroll, { passive: true });
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(onScroll);
      resizeObserver.observe(container);
    }
    return () => {
      container.removeEventListener('scroll', onScroll);
      resizeObserver?.disconnect();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [scrollContainerRef, conversationKey]);

  const rowHeights = useMemo(() => {
    void measureVersion;
    return messages.map(
      (msg) => measuredHeightsRef.current.get(msg.id) ?? estimateMessageHeight(msg)
    );
  }, [messages, measureVersion]);

  const range = useMemo(
    () =>
      computeVirtualMessageRange({
        heights: rowHeights,
        scrollTop: scrollMetrics.scrollTop,
        viewportHeight: scrollMetrics.viewportHeight,
        overscan: VIRTUAL_OVERSCAN_COUNT,
        anchorBottom: !scrollMetrics.measured
      }),
    [rowHeights, scrollMetrics.measured, scrollMetrics.scrollTop, scrollMetrics.viewportHeight]
  );

  const measureRowRef = useCallback((msgId: string, node: HTMLDivElement | null) => {
    if (!node) {
      return;
    }
    const nextHeight = Math.round(node.getBoundingClientRect().height) + VIRTUAL_ROW_GAP;
    if (nextHeight <= VIRTUAL_ROW_GAP) {
      return;
    }
    const prev = measuredHeightsRef.current.get(msgId);
    if (prev === undefined || Math.abs(prev - nextHeight) >= 4) {
      measuredHeightsRef.current.set(msgId, nextHeight);
      setMeasureVersion((v) => v + 1);
    }
  }, []);

  const latestCompletedAssistantMsgId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const cand = messages[i];
      if (
        cand &&
        cand.role === 'assistant' &&
        !cand.streaming &&
        cand.kind !== 'error' &&
        cand.kind !== 'aborted' &&
        cand.kind !== 'bridge_fallback' &&
        !cand.fallbackNotice
      ) {
        return cand.id;
      }
    }
    return undefined;
  }, [messages]);

  const handoffDisplay = useMemo(
    () =>
      computeThreadHandoffDisplay({
        messages,
        locale,
        activeAgentEngineType,
        activeAgentModelId,
        enabledModels,
        models,
        acpAgents
      }),
    [acpAgents, activeAgentEngineType, activeAgentModelId, enabledModels, locale, messages, models]
  );

  if (messages.length === 0 || range.endIndex < range.startIndex) {
    return null;
  }

  const visibleSlice = messages.slice(range.startIndex, range.endIndex + 1);

  return (
    <div
      data-testid="virtual-message-list"
      data-virtual-total={messages.length}
      data-virtual-rendered={visibleSlice.length}
      data-virtual-start={range.startIndex}
      data-virtual-end={range.endIndex}
      className="flex flex-col"
    >
      {range.topPadding > 0 && (
        <div
          data-virtual-spacer="top"
          aria-hidden="true"
          style={{ height: `${range.topPadding}px` }}
        />
      )}

      <div className="flex flex-col gap-7">
        {visibleSlice.map((msg, offsetIdx) => {
          const absIndex = range.startIndex + offsetIdx;
          const retryPrompt =
            msg.kind === 'error'
              ? msg.failedPrompt ?? (msg.id === latestErrorMsgId ? lastUserPrompt : undefined)
              : undefined;
          const canRetryError = Boolean(
            msg.kind === 'error' &&
              retryPrompt &&
              !isComposerLocked &&
              (msg.failedPrompt !== undefined || msg.id === latestErrorMsgId)
          );
          const divider = handoffDisplay.dividerBeforeMsgId.get(msg.id);
          const assistantModelLabel =
            msg.role === 'assistant' && (!msg.kind || msg.kind === 'chat') && !msg.fallbackNotice
              ? (handoffDisplay.attributionLabelByMsgId.get(msg.id) ??
                resolveAssistantDisplayName(
                  msg.modelId,
                  activeAgentModelId,
                  enabledModels,
                  models,
                  acpAgents
                ))
              : '';
          const showAttributionHeader =
            handoffDisplay.showAttributionByMsgId.get(msg.id) ?? true;
          let precedingUserTurn: number | undefined;
          if (msg.role === 'assistant') {
            for (let k = absIndex - 1; k >= 0; k -= 1) {
              if (messages[k]?.role === 'user') {
                precedingUserTurn = messages[k]?.turn;
                break;
              }
            }
          }
          const versionKey =
            precedingUserTurn !== undefined
              ? buildTurnVersionKey(msg.agentId, precedingUserTurn)
              : undefined;
          const versionGroup =
            versionKey && turnVersionsByKey
              ? ownRecordGet(turnVersionsByKey, versionKey)
              : undefined;

          return (
            <div
              key={msg.id}
              data-virtual-row-index={absIndex}
              data-message-row-id={msg.id}
              ref={(node) => measureRowRef(msg.id, node)}
            >
              {divider && (
                <div
                  role="separator"
                  data-testid="inline-handoff-divider"
                  data-handoff-kind={divider.kind}
                  className="mb-5 flex items-center gap-3 select-none"
                >
                  <span aria-hidden="true" className="h-px flex-1 bg-[var(--edge-whisper)]" />
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[11.5px] text-[var(--ink-muted)]">
                    {handoffDisplay.dividerEngineByMsgId.get(msg.id) && (
                      <EngineBrandIcon
                        engine={handoffDisplay.dividerEngineByMsgId.get(msg.id)}
                        size={12.5}
                        className="shrink-0 text-[var(--ink-muted)]"
                      />
                    )}
                    <span>{divider.label}</span>
                  </span>
                  <span aria-hidden="true" className="h-px flex-1 bg-[var(--edge-whisper)]" />
                </div>
              )}
              <MessageBubbleRow
                msg={msg}
                locale={locale}
                userTurnIndex={userTurnIndexByMsgId.get(msg.id)}
                assistantModelLabel={assistantModelLabel}
                assistantEngineType={handoffDisplay.originEngineByMsgId.get(msg.id) ?? activeAgentEngineType}
                activeAgentEngineType={activeAgentEngineType}
                allAgents={allAgents}
                showAttributionHeader={showAttributionHeader}
                isLatestAssistant={msg.id === latestCompletedAssistantMsgId}
                isActivelyThinking={Boolean(msg.streaming && isActivelyThinking)}
                canFork={canForkAny}
                canRewind={canRewindAny}
                isActionBusy={
                  busyMsgActionId === msg.id ||
                  (msg.lastMessageId !== undefined && busyMsgActionId === msg.lastMessageId)
                }
                defaultExpandThinking={defaultExpandThinking}
                canRetryError={canRetryError}
                retryPrompt={retryPrompt}
                resolvedChoices={resolvedChoicesByMsgId.get(msg.id)}
                acpAgents={acpAgents}
                enabledModels={enabledModels}
                versionGroup={versionGroup}
                versionKey={versionKey}
                onOpenCitation={onOpenCitation}
                onPreviewArtifact={onPreviewArtifact}
                onOpenLightbox={onOpenLightbox}
                onOpenSettings={onOpenSettings}
                onRetryError={onRetryError}
                onJumpToPeerAgent={onJumpToPeerAgent}
                onRetryWithEngine={onRetryWithEngine}
                onSelectTurnVersion={onSelectTurnVersion}
                onForkFromMessage={onForkFromMessage}
                onRewindToMessage={onRewindToMessage}
              />
            </div>
          );
        })}
      </div>

      {range.bottomPadding > 0 && (
        <div
          data-virtual-spacer="bottom"
          aria-hidden="true"
          style={{ height: `${range.bottomPadding}px` }}
        />
      )}
    </div>
  );
}
