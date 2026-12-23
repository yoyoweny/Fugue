import { useMemo } from 'react';
import type {
  AcpAgentDescriptor,
  AgentInstanceSummary,
  BridgeStatusSummary,
  ChatFileAttachment,
  ChatImageAttachment,
  CloudConnectionStatus,
  ExecutionMode,
  ModelProfile,
  ProjectWorkspace,
  ProviderModelConfigItem
} from '@fugue/protocol';
import { ChatStage } from '../components/ChatStage';
import type { EffectiveLocale } from '../i18n';
import { ownRecordGet } from '../state/helpers/preferences-storage';
import {
  useActiveAgentState,
  useAgentMessages,
  useWorkbenchSelector,
  type AcpPresetHealthView,
  type NewChatDraftState,
  type SendShortcutPreference,
  type WorkbenchState,
  type WorkbenchStore
} from '../state/workbench-store';
import type { ChatTurnMessage, PendingToolApproval } from '../state/workbench-types';
import { computeActiveStageGauge, shallowEqualObject } from './selectors';

export interface ChatStageHostProps {
  store: WorkbenchStore;
  locale: EffectiveLocale;
  activeAgent: AgentInstanceSummary | undefined;
  activeProject: ProjectWorkspace | undefined;
  isStandaloneActive: boolean;
  newChatDraft: NewChatDraftState | null;
  realProjects: ProjectWorkspace[];
  allAgents: AgentInstanceSummary[];
  projectAgents: AgentInstanceSummary[];
  enabledModels: ProviderModelConfigItem[];
  enabledBridges: BridgeStatusSummary[];
  acpAgents: AcpAgentDescriptor[];
  acpHealthById: Record<string, AcpPresetHealthView>;
  cloudStatus: CloudConnectionStatus;
  models: ModelProfile[];
  configuredModels: ProviderModelConfigItem[];
  sendShortcut: SendShortcutPreference;
  defaultExpandThinking: boolean;
  sortedPendingApprovals: PendingToolApproval[];
  labsSwarmEnabled: boolean;
  developerDiagnosticsEnabled: boolean;
  onSendPrompt: (
    prompt: string,
    attachments?: readonly ChatImageAttachment[],
    fileAttachments?: readonly ChatFileAttachment[],
    referencedPeerAgentIds?: readonly string[]
  ) => Promise<void>;
  onOpenProviderSettings: () => void;
  onOpenPermissionSettings: () => void;
  onOpenAccountSync: () => void;
  onNewStandaloneChat: () => void;
  onAddProject: (bindToDraft: boolean) => void;
}

/**
 * Fine-grained active-thread host subscribing strictly to `useAgentMessages(store, activeAgentId)`
 * and `useActiveAgentState(store)` so background agent streaming never re-renders the active stage.
 */
export function ChatStageHost({
  store,
  locale,
  activeAgent,
  activeProject,
  isStandaloneActive,
  newChatDraft,
  realProjects,
  allAgents,
  projectAgents,
  enabledModels,
  enabledBridges,
  acpAgents,
  acpHealthById,
  cloudStatus,
  models,
  configuredModels,
  sendShortcut,
  defaultExpandThinking,
  sortedPendingApprovals,
  labsSwarmEnabled,
  developerDiagnosticsEnabled,
  onSendPrompt,
  onOpenProviderSettings,
  onOpenPermissionSettings,
  onOpenAccountSync,
  onNewStandaloneChat,
  onAddProject
}: ChatStageHostProps) {
  const activeAgentState = useActiveAgentState(store);
  const rawAgentMessages = useAgentMessages(store, activeAgent?.agentId);

  const isDraftMode = !activeAgent && Boolean(newChatDraft);
  const activeComposerKey = isDraftMode
    ? newChatDraft?.projectId
      ? `draft:project:${newChatDraft.projectId}`
      : 'draft:standalone'
    : activeAgent
      ? `agent:${activeAgent.agentId}`
      : 'idle';

  const stageSlice = useWorkbenchSelector(
    store,
    (s: WorkbenchState) => ({
      draftProjectGit: newChatDraft?.projectId
        ? ownRecordGet(s.projectGitById, newChatDraft.projectId)
        : undefined,
      draftProjectGitLoading: Boolean(
        newChatDraft?.projectId && ownRecordGet(s.projectGitLoadingById, newChatDraft.projectId)
      ),
      workspaceTree:
        activeAgent && !isStandaloneActive
          ? ownRecordGet(s.workspaceTreeByAgent, activeAgent.agentId)
          : undefined,
      activeRemoteTarget: ownRecordGet(s.remoteTargetByKey, activeComposerKey) ?? null,
      permissionPolicy: s.permissionPolicy,
      pendingComposerInsert: s.pendingComposerInsert,
      composerFocusNonce: s.composerFocusNonce,
      previousDraft: activeAgent ? ownRecordGet(s.previousDraftByAgent, activeAgent.agentId) : undefined,
      diffs: s.diffs,
      pendingChoices: activeAgent ? ownRecordGet(s.pendingChoicesByAgent, activeAgent.agentId) : undefined,
      resolvedChoicesByCallId: s.resolvedChoicesByCallId,
      initialScrollTop: activeAgent ? ownRecordGet(s.scrollTopByAgent, activeAgent.agentId) : undefined,
      draftsByKey: s.draftsByKey,
      unsentAttachmentsByKey: s.unsentAttachmentsByKey,
      unsentChipsByKey: s.unsentChipsByKey,
      inspectorTurns: s.inspectorTurns,
      acpHandleState: activeAgent ? ownRecordGet(s.acpHandleStateByAgent, activeAgent.agentId) : undefined,
      acpScanning: s.acpScanning,
      acpScanSummary: s.acpScanSummary,
      historyPagination: activeAgent
        ? ownRecordGet(s.historyPaginationByAgent, activeAgent.agentId)
        : undefined,
      queuedFollowups: activeAgent
        ? ownRecordGet(s.queuedFollowupsByAgent, activeAgent.agentId)
        : undefined,
      turnVersionsByKey: s.turnVersionsByKey,
      lastPeerJumpBack: s.lastPeerJumpBack
    }),
    shallowEqualObject
  );

  const agentMessages = useMemo((): ChatTurnMessage[] => {
    if (!activeAgent || rawAgentMessages.length === 0) return [];
    return rawAgentMessages.every((msg) => msg.projectId === activeAgent.projectId)
      ? (rawAgentMessages as ChatTurnMessage[])
      : rawAgentMessages.filter((msg) => msg.projectId === activeAgent.projectId);
  }, [activeAgent, rawAgentMessages]);

  const agentDiffs = useMemo(
    () =>
      activeAgent
        ? stageSlice.diffs.filter(
            (d) => d.projectId === activeAgent.projectId && d.agentId === activeAgent.agentId
          )
        : [],
    [stageSlice.diffs, activeAgent]
  );

  const activeResolvedChoices = useMemo(
    () =>
      activeAgent
        ? Object.values(stageSlice.resolvedChoicesByCallId)
            .filter((item) => item.agentId === activeAgent.agentId)
            .sort((a, b) => a.resolvedAt - b.resolvedAt)
        : [],
    [stageSlice.resolvedChoicesByCallId, activeAgent]
  );

  const activeModel = useMemo(
    () => models.find((model) => model.id === activeAgent?.modelId),
    [models, activeAgent]
  );
  const activeConfiguredModel = useMemo(
    () => configuredModels.find((item) => item.modelId === activeAgent?.modelId),
    [configuredModels, activeAgent?.modelId]
  );

  const { latestGauge, showProjectionHint } = useMemo(
    () =>
      computeActiveStageGauge(
        activeAgent,
        stageSlice.inspectorTurns,
        activeConfiguredModel,
        activeModel
      ),
    [stageSlice.inspectorTurns, activeAgent, activeConfiguredModel, activeModel]
  );

  return (
    <ChatStage
      locale={locale}
      activeAgent={activeAgent ?? null}
      newChatDraft={newChatDraft}
      projects={realProjects}
      draftProjectGit={stageSlice.draftProjectGit}
      draftProjectGitLoading={stageSlice.draftProjectGitLoading}
      workspaceTree={stageSlice.workspaceTree}
      onRequestWorkspaceTree={
        activeAgent && !isStandaloneActive
          ? () => {
              void store.loadWorkspaceTree(activeAgent.agentId);
            }
          : undefined
      }
      allAgents={allAgents}
      projectAgents={projectAgents}
      enabledModels={enabledModels}
      enabledBridges={enabledBridges}
      acpAgents={acpAgents}
      acpHealthById={acpHealthById}
      acpHandleState={stageSlice.acpHandleState}
      acpScanning={stageSlice.acpScanning}
      acpScanSummary={stageSlice.acpScanSummary}
      onScanLocalAgents={() => {
        void store.scanLocalAcpAgents().catch(() => undefined);
      }}
      cloudStatus={cloudStatus}
      activeRemoteTarget={stageSlice.activeRemoteTarget}
      onRemoteTargetChange={(key, target) => store.setRemoteExecutionTarget(key, target)}
      models={models}
      sendShortcut={sendShortcut}
      reasoningEffort={
        activeAgent
          ? activeAgentState.reasoningEffort
          : (newChatDraft?.reasoningEffort ?? 'default')
      }
      executionMode={
        activeAgent ? activeAgentState.executionMode : store.getAgentExecutionMode(undefined)
      }
      onChangeExecutionMode={(mode: ExecutionMode) => {
        if (activeAgent) store.setAgentExecutionMode(activeAgent.agentId, mode);
      }}
      permissionPolicy={stageSlice.permissionPolicy}
      permissionMode={
        activeAgent
          ? (activeAgent.permissionMode ?? stageSlice.permissionPolicy.mode)
          : (newChatDraft?.permissionMode ?? stageSlice.permissionPolicy.mode)
      }
      defaultDirectoryScope={activeProject?.workspaceRoot}
      defaultExpandThinking={defaultExpandThinking}
      showProjectionHint={showProjectionHint}
      pendingComposerInsert={stageSlice.pendingComposerInsert}
      composerFocusNonce={stageSlice.composerFocusNonce}
      onConsumeComposerInsert={() => store.clearPendingComposerInsert()}
      previousDraft={stageSlice.previousDraft}
      onRestorePreviousDraft={
        activeAgent ? () => store.restorePreviousDraft(activeAgent.agentId) : undefined
      }
      onDismissPreviousDraft={
        activeAgent ? () => store.dismissPreviousDraft(activeAgent.agentId) : undefined
      }
      latestGauge={latestGauge}
      messages={agentMessages}
      activeActivity={activeAgent ? activeAgentState.activity : undefined}
      diffs={agentDiffs}
      approvals={sortedPendingApprovals}
      pendingChoices={stageSlice.pendingChoices ?? []}
      resolvedChoices={activeResolvedChoices}
      activePlan={activeAgent ? (activeAgentState.activePlan ?? null) : null}
      onApprovePlan={activeAgent ? () => store.approveAgentPlan(activeAgent.agentId) : undefined}
      onDismissPlan={activeAgent ? () => store.dismissAgentPlan(activeAgent.agentId) : undefined}
      onCompactSession={
        activeAgent
          ? (focus) => {
              void store.compactSession(activeAgent.agentId, focus);
            }
          : undefined
      }
      onPreviewArtifact={
        activeAgent
          ? (lang, code) => {
              store.openArtifactPreview(activeAgent.agentId, { lang, code });
            }
          : undefined
      }
      onExtractFileAttachment={(params) => store.extractFileAttachment(params)}
      initialScrollTop={stageSlice.initialScrollTop}
      onScrollTopChange={(agentId, scrollTop) => store.setAgentScrollTop(agentId, scrollTop)}
      persistedDraftsByKey={stageSlice.draftsByKey}
      persistedAttachmentsByKey={stageSlice.unsentAttachmentsByKey}
      persistedChipsByKey={stageSlice.unsentChipsByKey}
      onPersistDraft={(key, text) => store.setComposerDraft(key, text)}
      onPersistAttachments={(key, next) => store.setComposerAttachments(key, next)}
      onPersistChips={(key, next) => store.setComposerChips(key, next)}
      onSubmitChoice={(callId, answer) =>
        activeAgent ? store.submitUserChoice(activeAgent.agentId, callId, answer) : undefined
      }
      swarmMode={activeAgent ? activeAgentState.swarmMode : Boolean(newChatDraft?.swarmMode)}
      labsSwarmEnabled={labsSwarmEnabled}
      developerDiagnosticsEnabled={developerDiagnosticsEnabled}
      onToggleSwarmMode={() => store.toggleSwarmMode(activeAgent?.agentId)}
      onSendPrompt={(prompt, attachments, fileAttachments, referencedPeerAgentIds) =>
        onSendPrompt(prompt, attachments, fileAttachments, referencedPeerAgentIds)
      }
      historyPagination={stageSlice.historyPagination}
      onLoadOlderMessages={
        activeAgent ? () => store.loadOlderAgentHistory(activeAgent.agentId) : undefined
      }
      queuedFollowups={stageSlice.queuedFollowups}
      onEnqueueMidRunFollowup={
        activeAgent
          ? (input) => {
              store.enqueueMidRunFollowup(activeAgent.agentId, input);
            }
          : undefined
      }
      onSteerQueuedFollowup={
        activeAgent
          ? (itemId) => {
              void store.steerQueuedFollowup(activeAgent.agentId, itemId);
            }
          : undefined
      }
      onEditQueuedFollowup={
        activeAgent ? (itemId) => store.editQueuedFollowup(activeAgent.agentId, itemId) : undefined
      }
      turnVersionsByKey={stageSlice.turnVersionsByKey}
      onRetryWithEngine={
        activeAgent
          ? (assistantMsgId, engineType, modelId, providerId) => {
              void store.retryTurnWithEngine(
                activeAgent.agentId,
                assistantMsgId,
                engineType,
                modelId,
                providerId
              );
            }
          : undefined
      }
      onSelectTurnVersion={(versionKey, nextIndex) =>
        store.selectTurnVersion(versionKey, nextIndex)
      }
      lastPeerJumpBack={stageSlice.lastPeerJumpBack}
      onJumpToPeerAgent={(peerAgentId) => {
        store.jumpToPeerAgent(peerAgentId);
        store.setActiveMainView('chat');
      }}
      onDismissPeerJumpBack={() => store.dismissPeerJumpBack()}
      onForkFromMessage={async (messageId, meta) => {
        if (activeAgent) {
          await store.forkAgent(activeAgent.agentId, {
            upToMessageId: messageId,
            ...(meta?.lastMessageId ? { lastMessageId: meta.lastMessageId } : {}),
            ...(meta?.runId ? { runId: meta.runId } : {})
          });
        }
      }}
      onRewindToMessage={async (messageId, currentUnsentDraft, options) => {
        if (activeAgent) {
          await store.rewindToMessage(activeAgent.agentId, messageId, currentUnsentDraft, options);
        }
      }}
      onRetryFailedMessage={(errorMsgId, prompt) => store.retryFailedMessage(errorMsgId, prompt)}
      onAbortRun={(agentId) => {
        void store.abortActiveRun(agentId);
      }}
      onOpenCitation={(docId, startLine, endLine) => store.openCitation(docId, startLine, endLine)}
      onResolveApproval={(
        callId: string,
        approved: boolean,
        feedback?: string,
        rememberForSession?: boolean,
        allowDirectoryScope?: string
      ) => {
        void store.resolveToolApproval(
          callId,
          approved,
          feedback,
          rememberForSession,
          allowDirectoryScope
        );
      }}
      onSelectAgent={(agentId) => {
        store.selectAgent(agentId);
        store.setActiveMainView('chat');
      }}
      onOpenSettings={onOpenProviderSettings}
      onOpenPermissionSettings={onOpenPermissionSettings}
      onOpenAccountSync={onOpenAccountSync}
      onOpenInspector={() => {
        if (developerDiagnosticsEnabled) {
          store.openRightPanel('inspector');
        }
      }}
      onNewStandaloneChat={onNewStandaloneChat}
      onUpdateAgentConfig={(agentId, patch) => store.updateAgentConfig(agentId, patch)}
      onChangePermissionMode={(mode) => {
        if (!activeAgent && newChatDraft) store.setDraftPermissionMode(mode);
        else if (activeAgent) {
          void Promise.resolve(
            store.updateAgentConfig(activeAgent.agentId, { permissionMode: mode })
          ).catch(() => undefined);
        }
      }}
      onDraftProjectChange={(projectId) => store.setDraftProject(projectId)}
      onDraftAddProject={() => onAddProject(true)}
      onDraftBranchChange={(branch) => store.setDraftBranch(branch)}
      onDraftIsolationChange={(mode) => store.setDraftIsolationMode(mode)}
      onDraftModelChange={(engineType, modelId, providerId) =>
        store.setDraftModel(engineType, modelId, providerId)
      }
      onDraftEffortChange={(effort) => store.setDraftReasoningEffort(effort)}
      onDraftAcpConfigOptionChange={(engineType, configId, value, targetModelId, maybeEffort) =>
        store.setDraftAcpConfigOption(engineType, configId, value, targetModelId, maybeEffort)
      }
    />
  );
}
