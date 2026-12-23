import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getMessages } from '../i18n';
import { GENERAL_PROJECT_ID } from '../state/workbench-store';
import { ChatComposer } from './chat/ChatComposer';
import { assemblePromptWithChips } from './chat/composer/composer-chips-types';
import { useComposerChips } from './chat/composer/useComposerChips';
import { computeThreadHandoffDisplay } from './chat-stage/handoff-display';
import { StageActionDock } from './chat-stage/StageActionDock';
import { StageOverlays } from './chat-stage/StageOverlays';
import { StageViewport } from './chat-stage/StageViewport';
import { resolveStageViewState, type ChatStageProps } from './chat-stage/types';
import { useComposerDraftState } from './chat-stage/useComposerDraftState';
import { useModelSelectionState } from './chat-stage/useModelSelectionState';
import { useStageController } from './chat-stage/useStageController';

export {
  buildEngineModelKey,
  buildGroupedModelSelectorOptions,
  buildRemoteEngineKey,
  parseRemoteEngineKey
} from './chat-stage/model-selector-helpers';
export {
  DEFAULT_VISIBLE_MESSAGE_WINDOW,
  resolveStageViewState,
  type BuildGroupedModelSelectorOptionsInput,
  type ChatStageProps,
  type StageViewState
} from './chat-stage/types';
export {
  DEFAULT_VIRTUAL_VIEWPORT_HEIGHT,
  ESTIMATED_MESSAGE_ROW_HEIGHT,
  VIRTUAL_OVERSCAN_COUNT,
  computeVirtualMessageRange,
  estimateMessageHeight,
  type VirtualRangeResult
} from './chat-stage/virtual-range';

export function ChatStage(props: ChatStageProps) {
  const {
    locale,
    activeAgent,
    newChatDraft = null,
    projects = [],
    executionMode = 'build',
    messages,
    pendingChoices = [],
    activePlan = null
  } = props;

  const m = getMessages(locale);
  const [rewindConfirmMsgId, setRewindConfirmMsgId] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt: string } | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [changesExpanded, setChangesExpanded] = useState(false);
  const [dismissedSummaryId, setDismissedSummaryId] = useState<string | null>(null);

  const stageWrapperRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const isDraftMode = !activeAgent && Boolean(newChatDraft);
  const composerKey = isDraftMode
    ? newChatDraft?.projectId
      ? `draft:project:${newChatDraft.projectId}`
      : 'draft:standalone'
    : activeAgent
      ? `agent:${activeAgent.agentId}`
      : 'idle';

  useEffect(() => {
    setChangesExpanded(false);
  }, [activeAgent?.agentId]);

  useEffect(() => {
    setSubmitError(null);
  }, [composerKey]);

  const draftSetRef = useRef<(next: string | ((prev: string) => string)) => void>(() => undefined);
  const chipState = useComposerChips({
    composerKey,
    activeAgentId: activeAgent?.agentId,
    allAgents: props.allAgents ?? props.projectAgents,
    persistedChipsByKey: props.persistedChipsByKey,
    onPersistChips: props.onPersistChips,
    onExpandSnippetIntoDraft: (snippetText) => {
      draftSetRef.current((prev) =>
        prev.trim().length > 0 ? `${prev.trimEnd()}\n\n${snippetText}` : snippetText
      );
    }
  });

  const draftState = useComposerDraftState({
    composerKey,
    composerRef,
    activeAgent,
    newChatDraft,
    isDraftMode,
    persistedDraftsByKey: props.persistedDraftsByKey,
    persistedAttachmentsByKey: props.persistedAttachmentsByKey,
    onPersistDraft: props.onPersistDraft,
    onPersistAttachments: props.onPersistAttachments,
    pendingComposerInsert: props.pendingComposerInsert ?? null,
    onInsertChip: (chip) => {
      if (chip.peerAgentId) chipState.addPeerChipById(chip.peerAgentId);
      if (chip.workspaceFilePath) chipState.addFilePathChip({ path: chip.workspaceFilePath });
      if (chip.quoteText) chipState.addQuoteChip(chip.quoteText);
    },
    onConsumeComposerInsert: props.onConsumeComposerInsert,
    composerFocusNonce: props.composerFocusNonce ?? 0,
    onExtractFileAttachment: props.onExtractFileAttachment,
    setSubmitError
  });
  draftSetRef.current = draftState.setDraft;

  const modelState = useModelSelectionState(props, composerKey, isDraftMode);

  const clearDraftForKey = useCallback(
    (targetKey: string) => {
      draftState.setDraftForKey(targetKey, '');
      draftState.setAttachmentsForKey(targetKey, []);
      draftState.setFileAttachmentsForKey(targetKey, []);
      chipState.clearChipsForKey(targetKey);
    },
    [chipState, draftState]
  );

  const ctrl = useStageController({
    props,
    composerKey,
    hasAnyActiveModel: modelState.hasAnyActiveModel,
    scrollContainerRef,
    scrollEndRef,
    draftRef: draftState.draftRef,
    clearDraftForKey,
    setSubmitError,
    setRewindConfirmMsgId,
    setLightboxImage
  });

  const stageState = resolveStageViewState({
    hasAnyActiveModel: modelState.hasAnyActiveModel,
    messagesCount: messages.length,
    isDraftMode
  });

  const isInProject = Boolean(activeAgent && activeAgent.projectId !== GENERAL_PROJECT_ID);
  const boundProject = useMemo(() => {
    const targetId = isDraftMode
      ? newChatDraft?.projectId
      : activeAgent && activeAgent.projectId !== GENERAL_PROJECT_ID
        ? activeAgent.projectId
        : null;
    return targetId ? (projects.find((p) => p.projectId === targetId) ?? null) : null;
  }, [activeAgent, isDraftMode, newChatDraft?.projectId, projects]);

  const resolvedDefaultDirScope =
    props.defaultDirectoryScope ?? activeAgent?.worktreePath ?? boundProject?.workspaceRoot;

  const latestSummaryNotice = useMemo(() => {
    if (isDraftMode || messages.length === 0) return null;
    const notice = computeThreadHandoffDisplay({
      messages,
      locale,
      activeAgentEngineType: activeAgent?.engineType,
      activeAgentModelId: activeAgent?.modelId,
      enabledModels: props.enabledModels,
      models: props.models,
      acpAgents: props.acpAgents
    }).latestSummaryNotice;
    if (!notice || notice.id === dismissedSummaryId) {
      return null;
    }
    return notice;
  }, [
    activeAgent?.engineType,
    activeAgent?.modelId,
    dismissedSummaryId,
    isDraftMode,
    locale,
    messages,
    props.acpAgents,
    props.enabledModels,
    props.models
  ]);

  return (
    <>
      <StageViewport
        stageState={stageState}
        locale={locale}
        m={m}
        isDraftMode={isDraftMode}
        activeAgent={activeAgent}
        allAgents={props.allAgents ?? props.projectAgents}
        newChatDraft={newChatDraft}
        composerKey={composerKey}
        boundProject={boundProject}
        draftProjectGit={props.draftProjectGit}
        draftProjectGitLoading={props.draftProjectGitLoading ?? false}
        enabledModels={props.enabledModels}
        models={props.models}
        acpAgents={props.acpAgents}
        acpScanning={props.acpScanning}
        acpScanSummary={props.acpScanSummary}
        onScanLocalAgents={props.onScanLocalAgents}
        messages={messages}
        activeActivity={props.activeActivity}
        defaultExpandThinking={props.defaultExpandThinking ?? false}
        canForkAny={Boolean(props.onForkFromMessage && activeAgent)}
        canRewindAny={Boolean(props.onRewindToMessage && activeAgent)}
        busyMsgActionId={ctrl.busyMsgActionId}
        isComposerLocked={ctrl.isComposerLocked}
        latestErrorMsgId={ctrl.latestErrorMsgId}
        lastUserPrompt={ctrl.lastUserPrompt}
        userTurns={ctrl.userTurns}
        userTurnIndexByMsgId={ctrl.userTurnIndexByMsgId}
        resolvedChoicesByMsgId={ctrl.resolvedChoicesByMsgId}
        orphanResolvedChoices={ctrl.orphanResolvedChoices}
        showWorkingStatusRow={ctrl.showWorkingStatusRow}
        workingLabel={ctrl.workingLabel}
        elapsedSec={ctrl.elapsedSec}
        dedupedDiffs={ctrl.dedupedDiffs}
        diffTotals={ctrl.diffTotals}
        changesExpanded={changesExpanded}
        onToggleChanges={() => setChangesExpanded((prev) => !prev)}
        showBackToBottom={ctrl.showBackToBottom}
        onScrollToBottom={ctrl.scrollToBottom}
        onScroll={ctrl.handleMessagesScroll}
        stageWrapperRef={stageWrapperRef}
        scrollContainerRef={scrollContainerRef}
        scrollEndRef={scrollEndRef}
        onOpenSettings={props.onOpenSettings}
        onOpenAccountSync={props.onOpenAccountSync}
        onInstantStarter={(prompt) => void ctrl.triggerPromptSend(prompt, false)}
        onPrefillStarter={(prompt) => {
          draftState.setDraft(prompt);
          setSubmitError(null);
          window.requestAnimationFrame(() => {
            const el = composerRef.current;
            if (el) {
              el.focus();
              el.setSelectionRange(prompt.length, prompt.length);
            }
          });
        }}
        onOpenCitation={ctrl.stableOnOpenCitation}
        onPreviewArtifact={props.onPreviewArtifact ? ctrl.stableOnPreviewArtifact : undefined}
        onOpenLightbox={ctrl.stableOnOpenLightbox}
        onRetryError={ctrl.stableOnRetryError}
        historyPagination={props.historyPagination}
        onLoadOlderMessages={props.onLoadOlderMessages}
        lastPeerJumpBack={props.lastPeerJumpBack}
        onJumpToPeerAgent={props.onJumpToPeerAgent ?? props.onSelectAgent}
        onDismissPeerJumpBack={props.onDismissPeerJumpBack}
        onQuoteSelection={(text, messageId) => {
          chipState.addQuoteChip(text, messageId);
          window.requestAnimationFrame(() => composerRef.current?.focus());
        }}
        turnVersionsByKey={props.turnVersionsByKey}
        onRetryWithEngine={props.onRetryWithEngine}
        onSelectTurnVersion={props.onSelectTurnVersion}
        onForkFromMessage={ctrl.stableOnForkFromMessage}
        onRewindToMessage={ctrl.stableOnRewindToMessage}
      />

      <StageActionDock
        locale={locale}
        isDraftMode={isDraftMode}
        activeAgent={activeAgent}
        allAgents={props.allAgents ?? props.projectAgents}
        projectAgents={props.projectAgents}
        projects={projects}
        activePlan={activePlan}
        executionMode={executionMode}
        pendingChoices={pendingChoices}
        pendingApprovals={ctrl.pendingApprovals}
        queuedFollowups={props.queuedFollowups}
        onSteerQueuedFollowup={props.onSteerQueuedFollowup}
        onEditQueuedFollowup={props.onEditQueuedFollowup}
        resolvedPolicy={modelState.resolvedPolicy}
        defaultDirectoryScope={resolvedDefaultDirScope}
        onApprovePlan={props.onApprovePlan}
        onChangeExecutionMode={props.onChangeExecutionMode}
        onRevisePlan={() => {
          props.onRevisePlan?.();
          composerRef.current?.focus();
        }}
        onDismissPlan={props.onDismissPlan}
        onSubmitChoice={props.onSubmitChoice}
        onSelectAgent={props.onSelectAgent}
        onResolveApproval={props.onResolveApproval}
      />

      <StageOverlays
        locale={locale}
        m={m}
        rewindConfirmMsgId={rewindConfirmMsgId}
        onCancelRewind={() => setRewindConfirmMsgId(null)}
        onConfirmRewind={(targetId, restoreFiles) => {
          setRewindConfirmMsgId(null);
          ctrl.executeRewindToMessage(targetId, restoreFiles);
        }}
        lightboxImage={lightboxImage}
        onCloseLightbox={() => setLightboxImage(null)}
      />

      {stageState !== 'cold-empty' && (
        <ChatComposer
          locale={locale}
          composerRef={composerRef}
          draft={draftState.draft}
          onDraftChange={draftState.setDraft}
          attachments={draftState.attachments}
          onAttachmentsChange={draftState.setAttachments}
          fileAttachments={draftState.fileAttachments}
          onFileAttachmentsChange={draftState.setFileAttachments}
          onExtractFileAttachment={props.onExtractFileAttachment}
          onPickNativeAttachments={draftState.handlePickNativeAttachments}
          onCompactSession={props.onCompactSession ? () => props.onCompactSession?.() : undefined}
          peerAgents={props.allAgents ?? props.projectAgents}
          previousDraft={props.previousDraft}
          onRestorePreviousDraft={props.onRestorePreviousDraft}
          onDismissPreviousDraft={props.onDismissPreviousDraft}
          activeAgent={activeAgent}
          newChatDraft={newChatDraft}
          isDraftMode={isDraftMode}
          isInProject={isInProject}
          hasAnyActiveModel={modelState.hasAnyActiveModel}
          activeModelVisionSupported={modelState.activeModelVisionSupported}
          projects={projects}
          draftProjectGit={props.draftProjectGit}
          draftProjectGitLoading={props.draftProjectGitLoading ?? false}
          workspaceTree={props.workspaceTree}
          onRequestWorkspaceTree={props.onRequestWorkspaceTree}
          messagesCount={messages.length}
          sendShortcut={props.sendShortcut}
          isWorking={ctrl.isWorking}
          isAwaitingApproval={ctrl.isAwaitingApproval}
          activeAgentPendingApprovalsCount={ctrl.activeAgentPendingApprovals.length}
          pendingChoicesCount={pendingChoices.length}
          isSendBlocked={ctrl.isSendBlocked}
          showProjectionHint={props.showProjectionHint ?? false}
          summaryHandoffNotice={latestSummaryNotice}
          onDismissSummaryHandoffNotice={(id) => setDismissedSummaryId(id)}
          engineSwitchNotice={modelState.engineSwitchNotice}
          submitError={submitError}
          onSubmitErrorChange={setSubmitError}
          latestGauge={props.latestGauge}
          effectiveEngineType={modelState.effectiveEngineType}
          effectiveModelId={modelState.effectiveModelId}
          acpAgents={props.acpAgents ?? []}
          acpHealthById={props.acpHealthById}
          acpHandleState={props.acpHandleState}
          enabledBridges={props.enabledBridges}
          enabledModels={props.enabledModels}
          models={props.models}
          cloudStatus={props.cloudStatus}
          activeRemoteTarget={props.activeRemoteTarget}
          currentSelectorValue={modelState.currentSelectorValue}
          modelSelectorOptions={modelState.modelSelectorOptions}
          thinkingCapability={modelState.thinkingCapability}
          validEffortValue={modelState.validEffortValue}
          availableEffortOptions={modelState.availableEffortOptions}
          effortSelectorOptions={modelState.effortSelectorOptions}
          resolvedPolicy={modelState.resolvedPolicy}
          effectivePermissionMode={modelState.effectivePermissionMode}
          executionMode={executionMode}
          onChangeExecutionMode={props.onChangeExecutionMode}
          swarmMode={props.swarmMode ?? false}
          labsSwarmEnabled={props.labsSwarmEnabled ?? false}
          developerDiagnosticsEnabled={props.developerDiagnosticsEnabled ?? false}
          onToggleSwarmMode={props.onToggleSwarmMode}
          chips={chipState.chips}
          highlightedPeerId={chipState.highlightedPeerId}
          onAddPeerChip={(peer) => chipState.addPeerChip(peer)}
          onAddFilePathChip={(file) => chipState.addFilePathChip(file)}
          onAddPastedSnippet={(text, lines, chars) =>
            chipState.addPastedSnippet(text, lines, chars)
          }
          onRemovePeerChip={chipState.removePeerChip}
          onRemoveFilePathChip={chipState.removeFilePathChip}
          onRemoveQuoteChip={chipState.removeQuoteChip}
          onRemovePastedSnippet={chipState.removePastedSnippet}
          onExpandPastedSnippet={chipState.expandPastedSnippet}
          onRemoveLastChip={chipState.removeLastChip}
          onSubmit={(opts) => {
            const assembled = assemblePromptWithChips(draftState.draft, chipState.chips);
            void ctrl.triggerPromptSend(
              assembled.promptText,
              true,
              draftState.attachments,
              draftState.fileAttachments,
              assembled.referencedPeerAgentIds,
              opts
            );
          }}
          onAbortRun={props.onAbortRun}
          onOpenSettings={props.onOpenSettings}
          onOpenPermissionSettings={props.onOpenPermissionSettings}
          onOpenInspector={props.onOpenInspector}
          onNewStandaloneChat={props.onNewStandaloneChat}
          onModelSelectionChange={modelState.handleModelSelectionChange}
          onSelectEngineModel={modelState.handleSelectEngineModel}
          onSelectAcpConfigOption={modelState.handleSelectAcpConfigOption}
          onEffortChange={modelState.handleEffortChange}
          onPermissionModeChange={modelState.handlePermissionModeChange}
          onUpdateAgentConfig={props.onUpdateAgentConfig}
          onDraftProjectChange={props.onDraftProjectChange}
          onDraftAddProject={props.onDraftAddProject}
          onDraftBranchChange={props.onDraftBranchChange}
          onDraftIsolationChange={props.onDraftIsolationChange}
        />
      )}
    </>
  );
}
