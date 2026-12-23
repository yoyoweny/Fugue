import { useCallback, type RefObject } from 'react';
import { ArrowLeft, ArrowUp, CircleNotch } from '@phosphor-icons/react';
import type {
  AcpAgentDescriptor,
  AgentEngineType,
  AgentInstanceSummary,
  ModelProfile,
  ProjectInspectGitRpcResult,
  ProjectWorkspace,
  ProviderModelConfigItem
} from '@fugue/protocol';
import type { EffectiveLocale, Messages } from '../../i18n';
import type {
  AcpScanSummary,
  AgentRunActivity,
  NewChatDraftState
} from '../../state/workbench-store';
import type {
  AgentHistoryPaginationState,
  ArtifactPreviewLanguage,
  ChatTurnMessage,
  MultiAgentDiffCard,
  ResolvedUserChoice,
  TurnVersionGroup
} from '../../state/workbench-types';
import { ResolvedChoicesStrip } from '../chat/ApprovalChoiceCards';
import { TurnMinimap, type TurnMinimapEntry } from '../TurnMinimap';
import { CodeChangesFold } from './CodeChangesFold';
import { EmptyAndDraftStage } from './EmptyAndDraftStage';
import { SelectionMicroBubble } from './SelectionMicroBubble';
import type { StageViewState } from './types';
import { VirtualMessageList } from './VirtualMessageList';

const MIN_MESSAGES_FOR_MINIMAP = 8;

export interface StageViewportProps {
  stageState: StageViewState;
  locale: EffectiveLocale;
  m: Messages;
  isDraftMode: boolean;
  activeAgent: AgentInstanceSummary | null;
  allAgents?: readonly AgentInstanceSummary[];
  newChatDraft: NewChatDraftState | null;
  composerKey: string;
  boundProject: ProjectWorkspace | null;
  draftProjectGit?: ProjectInspectGitRpcResult;
  draftProjectGitLoading: boolean;
  enabledModels: readonly ProviderModelConfigItem[];
  models: readonly ModelProfile[];
  acpAgents?: readonly AcpAgentDescriptor[];
  acpScanning?: boolean;
  acpScanSummary?: AcpScanSummary | null;
  onScanLocalAgents?: () => void;
  messages: readonly ChatTurnMessage[];
  activeActivity?: AgentRunActivity;
  defaultExpandThinking: boolean;
  canForkAny: boolean;
  canRewindAny: boolean;
  busyMsgActionId: string | null;
  isComposerLocked: boolean;
  latestErrorMsgId?: string;
  lastUserPrompt?: string;
  userTurns: readonly TurnMinimapEntry[];
  userTurnIndexByMsgId: ReadonlyMap<string, number>;
  resolvedChoicesByMsgId: ReadonlyMap<string, readonly ResolvedUserChoice[]>;
  orphanResolvedChoices: readonly ResolvedUserChoice[];
  showWorkingStatusRow: boolean;
  workingLabel: string;
  elapsedSec: number;
  dedupedDiffs: readonly MultiAgentDiffCard[];
  diffTotals: { additions: number; deletions: number };
  changesExpanded: boolean;
  onToggleChanges: () => void;
  showBackToBottom: boolean;
  onScrollToBottom: () => void;
  onScroll: () => void;
  stageWrapperRef: RefObject<HTMLDivElement | null>;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  scrollEndRef: RefObject<HTMLDivElement | null>;
  onOpenSettings: () => void;
  onOpenAccountSync?: () => void;
  onInstantStarter: (prompt: string) => void;
  onPrefillStarter: (prompt: string) => void;
  onOpenCitation: (docId: string, startLine: number, endLine: number) => void;
  onPreviewArtifact?: (lang: ArtifactPreviewLanguage, code: string) => void;
  onOpenLightbox: (src: string, alt: string) => void;
  onRetryError: (errorMsgId: string, prompt: string) => void;
  historyPagination?: AgentHistoryPaginationState;
  onLoadOlderMessages?: () => Promise<number> | void;
  lastPeerJumpBack?: { fromAgentId: string; fromDisplayName: string; toAgentId: string } | null;
  onJumpToPeerAgent?: (peerAgentId: string) => void;
  onDismissPeerJumpBack?: () => void;
  onQuoteSelection?: (text: string, messageId: string) => void;
  turnVersionsByKey?: Readonly<Record<string, TurnVersionGroup>>;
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

export function StageViewport(props: StageViewportProps) {
  const {
    stageState,
    locale,
    m,
    isDraftMode,
    activeAgent,
    newChatDraft,
    composerKey,
    boundProject,
    draftProjectGit,
    draftProjectGitLoading,
    messages,
    userTurns,
    showBackToBottom,
    stageWrapperRef,
    scrollContainerRef,
    scrollEndRef
  } = props;

  const zh = locale === 'zh-CN';
  const showTurnMinimap = Boolean(
    stageState === 'active-thread' &&
      !isDraftMode &&
      activeAgent &&
      messages.length >= MIN_MESSAGES_FOR_MINIMAP &&
      userTurns.length >= 2
  );

  const triggerLoadOlderPreservingScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!props.onLoadOlderMessages || !props.historyPagination?.hasMore || props.historyPagination.loadingMore) {
      return;
    }
    const prevHeight = container?.scrollHeight ?? 0;
    const prevTop = container?.scrollTop ?? 0;
    void Promise.resolve(props.onLoadOlderMessages()).then(() => {
      window.requestAnimationFrame(() => {
        const el = scrollContainerRef.current;
        if (!el || prevHeight <= 0) return;
        const delta = el.scrollHeight - prevHeight;
        if (delta > 0) {
          el.scrollTop = prevTop + delta;
        }
      });
    });
  }, [props, scrollContainerRef]);

  const handleViewportScroll = useCallback(() => {
    props.onScroll();
    const container = scrollContainerRef.current;
    if (
      container &&
      container.scrollTop < 120 &&
      props.historyPagination?.hasMore &&
      !props.historyPagination.loadingMore
    ) {
      triggerLoadOlderPreservingScroll();
    }
  }, [props, scrollContainerRef, triggerLoadOlderPreservingScroll]);

  const showJumpBack = Boolean(
    props.lastPeerJumpBack &&
      activeAgent &&
      props.lastPeerJumpBack.toAgentId === activeAgent.agentId &&
      props.onJumpToPeerAgent
  );

  return (
    <div
      ref={stageWrapperRef}
      data-stage-state={stageState}
      className="relative flex flex-1 min-h-0 flex-col"
    >
      {showTurnMinimap && activeAgent && (
        <div
          data-testid="turn-minimap-zone"
          className="pointer-events-auto absolute inset-y-0 right-0 z-20 w-8 opacity-0 hover:opacity-100 focus-within:opacity-100 transition-opacity duration-200 [&_[data-turn-minimap]]:left-auto [&_[data-turn-minimap]]:right-1.5 [&_[data-turn-minimap]]:flex-row-reverse"
        >
          <TurnMinimap
            locale={locale}
            title={activeAgent.displayName}
            turns={userTurns}
            scrollContainerRef={scrollContainerRef}
            stageWrapperRef={stageWrapperRef}
          />
        </div>
      )}

      <div
        ref={scrollContainerRef}
        onScroll={handleViewportScroll}
        className="fg-no-scrollbar fg-scroll-contain flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-8"
      >
        {stageState !== 'active-thread' ? (
          <>
            <EmptyAndDraftStage
              stageState={stageState}
              m={m}
              boundProject={boundProject}
              branchName={newChatDraft?.baseBranch ?? activeAgent?.worktreeBranch ?? activeAgent?.baseBranch}
              draftProjectGit={draftProjectGit}
              draftProjectGitLoading={draftProjectGitLoading}
              isComposerLocked={props.isComposerLocked}
              acpScanning={props.acpScanning}
              acpScanSummary={props.acpScanSummary}
              onScanLocalAgents={props.onScanLocalAgents}
              onOpenSettings={props.onOpenSettings}
              onOpenAccountSync={props.onOpenAccountSync}
              onInstantStarter={props.onInstantStarter}
              onPrefillStarter={props.onPrefillStarter}
            />
            <div ref={scrollEndRef} data-chat-scroll-end="true" aria-hidden="true" className="h-px w-full" />
          </>
        ) : (
          <div className="mx-auto max-w-[680px]">
            {showJumpBack && props.lastPeerJumpBack && (
              <div
                data-testid="peer-jump-back-bar"
                className="mb-4 flex items-center justify-between gap-2 rounded-[10px] bg-[var(--surface-field)] px-3 py-1.5 text-[12px] ring-1 ring-inset ring-[var(--edge-whisper)]"
              >
                <button
                  type="button"
                  onClick={() => {
                    const target = props.lastPeerJumpBack!.fromAgentId;
                    props.onDismissPeerJumpBack?.();
                    props.onJumpToPeerAgent?.(target);
                  }}
                  className="inline-flex items-center gap-1.5 font-medium text-[var(--accent-ink)] hover:underline cursor-pointer"
                >
                  <ArrowLeft size={12.5} weight="bold" aria-hidden="true" />
                  <span>
                    {zh
                      ? `返回 ${props.lastPeerJumpBack.fromDisplayName}`
                      : `Back to ${props.lastPeerJumpBack.fromDisplayName}`}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={props.onDismissPeerJumpBack}
                  className="text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  {zh ? '关闭' : 'Dismiss'}
                </button>
              </div>
            )}

            {props.historyPagination?.hasMore && props.onLoadOlderMessages && (
              <div className="mb-5 flex justify-center">
                <button
                  type="button"
                  data-testid="load-older-messages-btn"
                  disabled={props.historyPagination.loadingMore}
                  onClick={triggerLoadOlderPreservingScroll}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-field)] px-3.5 py-1.5 text-[12px] text-[var(--ink-secondary)] ring-1 ring-inset ring-[var(--edge-whisper)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-55 transition-colors cursor-pointer"
                >
                  {props.historyPagination.loadingMore && (
                    <CircleNotch size={12} weight="bold" className="animate-spin" aria-hidden="true" />
                  )}
                  <span>
                    {props.historyPagination.loadingMore
                      ? zh
                        ? '正在加载更早消息…'
                        : 'Loading earlier messages…'
                      : zh
                        ? '加载更早消息'
                        : 'Load earlier messages'}
                  </span>
                </button>
              </div>
            )}

            <VirtualMessageList
              conversationKey={activeAgent?.agentId ?? composerKey}
              messages={messages}
              scrollContainerRef={scrollContainerRef}
              locale={locale}
              activeAgentEngineType={activeAgent?.engineType}
              activeAgentModelId={activeAgent?.modelId}
              allAgents={props.allAgents}
              enabledModels={props.enabledModels}
              models={props.models}
              acpAgents={props.acpAgents}
              userTurnIndexByMsgId={props.userTurnIndexByMsgId}
              resolvedChoicesByMsgId={props.resolvedChoicesByMsgId}
              isActivelyThinking={props.activeActivity?.phase === 'thinking'}
              canForkAny={props.canForkAny}
              canRewindAny={props.canRewindAny}
              busyMsgActionId={props.busyMsgActionId}
              defaultExpandThinking={props.defaultExpandThinking}
              isComposerLocked={props.isComposerLocked}
              latestErrorMsgId={props.latestErrorMsgId}
              lastUserPrompt={props.lastUserPrompt}
              turnVersionsByKey={props.turnVersionsByKey}
              onOpenCitation={props.onOpenCitation}
              onPreviewArtifact={props.onPreviewArtifact}
              onOpenLightbox={props.onOpenLightbox}
              onOpenSettings={props.onOpenSettings}
              onRetryError={props.onRetryError}
              onJumpToPeerAgent={props.onJumpToPeerAgent}
              onRetryWithEngine={props.onRetryWithEngine}
              onSelectTurnVersion={props.onSelectTurnVersion}
              onForkFromMessage={props.onForkFromMessage}
              onRewindToMessage={props.onRewindToMessage}
            />

            {props.orphanResolvedChoices.length > 0 && (
              <ResolvedChoicesStrip
                locale={locale}
                choices={props.orphanResolvedChoices}
                className="mt-4 flex flex-wrap items-center gap-1.5"
              />
            )}

            {props.showWorkingStatusRow && (
              <div
                role="status"
                aria-live="polite"
                className="mt-6 flex items-center gap-2.5 text-[13px] text-[var(--ink-secondary)]"
              >
                <span className="fg-dot-pulse" aria-hidden="true" />
                <span>{props.workingLabel}</span>
                {props.elapsedSec >= 2 && (
                  <span className="font-mono text-[11.5px] text-[var(--ink-muted)]">
                    {props.elapsedSec}s
                  </span>
                )}
              </div>
            )}

            <CodeChangesFold
              diffs={props.dedupedDiffs}
              totals={props.diffTotals}
              expanded={props.changesExpanded}
              onToggle={props.onToggleChanges}
              m={m}
            />

            <div ref={scrollEndRef} data-chat-scroll-end="true" aria-hidden="true" className="h-px w-full" />
          </div>
        )}
      </div>

      {stageState === 'active-thread' && props.onQuoteSelection && (
        <SelectionMicroBubble
          locale={locale}
          containerRef={scrollContainerRef}
          canFork={props.canForkAny}
          onQuoteSelection={props.onQuoteSelection}
          onForkFromMessage={props.onForkFromMessage}
        />
      )}

      {stageState === 'active-thread' && showBackToBottom && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center">
          <button
            type="button"
            data-testid="back-to-bottom-btn"
            aria-label={m.stage.backToBottom}
            title={m.stage.backToBottom}
            onClick={props.onScrollToBottom}
            className="pointer-events-auto inline-flex h-9 w-9 items-center justify-center rounded-full border border-[var(--edge-subtle)] bg-[var(--surface-elevated)] text-[var(--ink-primary)] shadow-[var(--shadow-composer)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
          >
            <ArrowUp size={15} weight="bold" className="rotate-180" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
