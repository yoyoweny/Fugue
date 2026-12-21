import type { RefObject } from 'react';
import { ArrowUp } from '@phosphor-icons/react';
import type {
  AcpAgentDescriptor,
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
  ArtifactPreviewLanguage,
  ChatTurnMessage,
  MultiAgentDiffCard,
  ResolvedUserChoice
} from '../../state/workbench-types';
import { ResolvedChoicesStrip } from '../chat/ApprovalChoiceCards';
import { TurnMinimap, type TurnMinimapEntry } from '../TurnMinimap';
import { CodeChangesFold } from './CodeChangesFold';
import { EmptyAndDraftStage } from './EmptyAndDraftStage';
import type { StageViewState } from './types';
import { VirtualMessageList } from './VirtualMessageList';

const MIN_MESSAGES_FOR_MINIMAP = 8;

export interface StageViewportProps {
  stageState: StageViewState;
  locale: EffectiveLocale;
  m: Messages;
  isDraftMode: boolean;
  activeAgent: AgentInstanceSummary | null;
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

  const showTurnMinimap = Boolean(
    stageState === 'active-thread' &&
      !isDraftMode &&
      activeAgent &&
      messages.length >= MIN_MESSAGES_FOR_MINIMAP &&
      userTurns.length >= 2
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
        onScroll={props.onScroll}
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
            <VirtualMessageList
              conversationKey={activeAgent?.agentId ?? composerKey}
              messages={messages}
              scrollContainerRef={scrollContainerRef}
              locale={locale}
              activeAgentEngineType={activeAgent?.engineType}
              activeAgentModelId={activeAgent?.modelId}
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
              onOpenCitation={props.onOpenCitation}
              onPreviewArtifact={props.onPreviewArtifact}
              onOpenLightbox={props.onOpenLightbox}
              onOpenSettings={props.onOpenSettings}
              onRetryError={props.onRetryError}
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
