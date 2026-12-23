import {
  normalizeReasoningEffort,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type ExecutionMode,
  type ReasoningEffortLevel,
  type ReferencedPeerSnapshot
} from '@fugue/protocol';
import { trackPromptSubmitted } from '../../services/desktop-diagnostics';
import {
  classifyRunError,
  cloneAttachments,
  cloneFileAttachments,
  deriveAgentTitleFromPrompt,
  generateClientId,
  hasSwarmSlashPrefix,
  isGenericAgentTitle,
  resolveInteractionScopedKey
} from '../helpers/interaction-and-utils';
import { clampEffortForCapability } from '../helpers/model-capabilities';
import { omitRecordKey, ownRecordGet, withOwnRecordValue } from '../helpers/preferences-storage';
import type { ChatTurnMessage } from '../workbench-types';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID, type SendPromptOptions } from './types';

export async function sendPrompt(
  ctx: WorkbenchStoreContext,
  text: string,
  options?: SendPromptOptions
): Promise<void> {
  if (ctx.isDisposed()) {
    return;
  }
  const prompt = text.trim();
  const clonedAttachments = cloneAttachments(options?.attachments);
  const clonedFileAttachments = cloneFileAttachments(options?.fileAttachments);
  const referencedPeerAgentIds =
    options?.referencedPeerAgentIds && options.referencedPeerAgentIds.length > 0
      ? Array.from(new Set(options.referencedPeerAgentIds.map((id) => id.trim()).filter(Boolean)))
      : undefined;
  if (
    !prompt &&
    (!clonedAttachments || clonedAttachments.length === 0) &&
    (!clonedFileAttachments || clonedFileAttachments.length === 0) &&
    (!referencedPeerAgentIds || referencedPeerAgentIds.length === 0)
  ) {
    return;
  }

  let targetAgentId = options?.agentId?.trim() || ctx.getState().activeAgentId;
  if (!targetAgentId) {
    const initialClient = ctx.getClient();
    const wasInitiallyLive = ctx.getState().connectionMode === 'live' && Boolean(initialClient);
    await ctx.createStandaloneChat();
    if (ctx.isDisposed() || (wasInitiallyLive && ctx.getClient() !== initialClient)) {
      return;
    }
    targetAgentId = ctx.getState().activeAgentId;
  }

  const state = ctx.getState();
  const { connectionMode } = state;
  if (!targetAgentId) {
    return;
  }

  const activeAgent = state.agents.find((a) => a.agentId === targetAgentId);
  const activeChoices = ownRecordGet(state.pendingChoicesByAgent, targetAgentId) ?? [];
  const hasAnyAttachments =
    (clonedAttachments && clonedAttachments.length > 0) ||
    (clonedFileAttachments && clonedFileAttachments.length > 0);
  if (activeChoices.length > 0 && prompt.length > 0 && !hasAnyAttachments) {
    const choiceClient = ctx.getClient();
    const choiceWasLive = connectionMode === 'live' && Boolean(choiceClient);
    await ctx.submitUserChoice(targetAgentId, resolveInteractionScopedKey(activeChoices[0]!), {
      selectedOptionIds: [],
      customText: prompt
    });
    if (ctx.isDisposed() || (choiceWasLive && ctx.getClient() !== choiceClient)) {
      return;
    }
    ctx.setState((prev) => ({
      ...prev,
      draftsByKey: omitRecordKey(prev.draftsByKey, `agent:${targetAgentId}`),
      previousDraftByAgent: omitRecordKey(prev.previousDraftByAgent, targetAgentId)
    }));
    return;
  }

  const isAwaitingApprovalSteer =
    activeAgent?.lifecycleState === 'AWAITING_APPROVAL' ||
    state.approvals.some((a) => a.agentId === targetAgentId && a.status === 'pending');
  const isMidRunSteer = activeAgent?.lifecycleState === 'WORKING' || isAwaitingApprovalSteer;

  const targetProjectId =
    options?.projectId?.trim() ||
    activeAgent?.projectId ||
    state.activeProjectId ||
    GENERAL_PROJECT_ID;
  const swarmMode =
    options?.swarmMode === true ||
    hasSwarmSlashPrefix(prompt) ||
    Boolean(ownRecordGet(state.swarmModeByAgent, targetAgentId));
  const executionMode: ExecutionMode =
    options?.executionMode ?? ownRecordGet(state.executionModeByAgent, targetAgentId) ?? 'build';

  const optimisticReferencedPeers: ReferencedPeerSnapshot[] | undefined =
    referencedPeerAgentIds && referencedPeerAgentIds.length > 0
      ? referencedPeerAgentIds
          .map((peerId) => state.agents.find((a) => a.agentId === peerId))
          .filter((peer): peer is NonNullable<typeof peer> => Boolean(peer))
          .map((peer) => ({
            agentId: peer.agentId,
            displayName: peer.displayName,
            engineType: peer.engineType,
            ...(peer.projectId ? { projectId: peer.projectId } : {})
          }))
      : undefined;

  if (activeAgent && isGenericAgentTitle(activeAgent.displayName)) {
    const autoTitle = deriveAgentTitleFromPrompt(
      prompt ||
        (clonedAttachments?.length
          ? clonedAttachments[0]?.fileName ?? 'Image'
          : clonedFileAttachments?.length
            ? clonedFileAttachments[0]?.fileName ?? 'File'
            : optimisticReferencedPeers?.length
              ? `@${optimisticReferencedPeers[0]!.displayName}`
              : ''),
      24
    );
    if (autoTitle.length > 0) {
      void ctx.renameAgent(targetAgentId, autoTitle).catch(() => undefined);
    }
  }

  const agentMessages = state.messages.filter((m) => m.agentId === targetAgentId);
  const nextTurn = agentMessages.reduce((max, item) => Math.max(max, item.turn), 0) + 1;
  const rawEffort: ReasoningEffortLevel =
    normalizeReasoningEffort(
      ownRecordGet(state.reasoningEffortByAgent, targetAgentId) ?? activeAgent?.reasoningEffort
    ) ?? 'default';
  const reasoningEffort = activeAgent
    ? clampEffortForCapability(
        activeAgent.engineType,
        activeAgent.modelId,
        rawEffort,
        state.models,
        state.configuredModels,
        state.acpAgents,
        ownRecordGet(state.acpHandleStateByAgent, targetAgentId)
      )
    : rawEffort;

  const runId = generateClientId('run');
  const clientMessageId = generateClientId('user');
  if (!isMidRunSteer) {
    ctx.promptByRunId.set(runId, prompt);
  }

  const startedAt = Date.now();
  trackPromptSubmitted(targetAgentId, activeAgent?.engineType, executionMode);
  const userMsg: ChatTurnMessage = {
    id: clientMessageId,
    projectId: targetProjectId,
    agentId: targetAgentId,
    runId,
    role: 'user',
    kind: 'chat',
    turn: nextTurn,
    text: prompt,
    ...(clonedAttachments && clonedAttachments.length > 0
      ? { attachments: clonedAttachments }
      : {}),
    ...(clonedFileAttachments && clonedFileAttachments.length > 0
      ? { fileAttachments: clonedFileAttachments }
      : {}),
    ...(optimisticReferencedPeers && optimisticReferencedPeers.length > 0
      ? { referencedPeers: optimisticReferencedPeers }
      : {}),
    createdAt: startedAt
  };

  ctx.setState((prev) => ({
    ...prev,
    messages: [...prev.messages, userMsg],
    draftsByKey: omitRecordKey(prev.draftsByKey, `agent:${targetAgentId}`),
    unsentAttachmentsByKey: omitRecordKey(prev.unsentAttachmentsByKey, `agent:${targetAgentId}`),
    unsentChipsByKey: omitRecordKey(prev.unsentChipsByKey, `agent:${targetAgentId}`),
    previousDraftByAgent: omitRecordKey(prev.previousDraftByAgent, targetAgentId),
    agents: prev.agents.map((a) =>
      a.agentId === targetAgentId ? { ...a, lifecycleState: 'WORKING' } : a
    ),
    ...(isAwaitingApprovalSteer
      ? {
          approvals: prev.approvals.map((a) =>
            a.agentId === targetAgentId && a.status === 'pending'
              ? {
                  ...a,
                  status: 'rejected',
                  feedback: `Superseded by new user instruction: ${prompt}`
                }
              : a
          )
        }
      : {}),
    agentActivityById: withOwnRecordValue(
      prev.agentActivityById,
      targetAgentId,
      isMidRunSteer
        ? (ownRecordGet(prev.agentActivityById, targetAgentId) ?? { phase: 'connecting', startedAt })
        : { phase: 'connecting', startedAt }
    )
  }));

  const client = ctx.getClient();
  if (connectionMode === 'live' && client) {
    const activeRemoteTarget = ownRecordGet(ctx.getState().remoteTargetByKey, `agent:${targetAgentId}`);
    if (activeRemoteTarget) {
      await ctx.dispatchPromptViaRemoteHost({
        target: activeRemoteTarget,
        localProjectId: targetProjectId,
        localAgentId: targetAgentId,
        prompt,
        runId,
        nextTurn,
        clientMessageId,
        reasoningEffort,
        executionMode,
        ...(activeAgent?.permissionMode !== undefined
          ? { permissionMode: activeAgent.permissionMode }
          : {}),
        ...(swarmMode ? { swarmMode: true } : {}),
        ...(clonedAttachments && clonedAttachments.length > 0
          ? { attachments: clonedAttachments }
          : {}),
        ...(clonedFileAttachments && clonedFileAttachments.length > 0
          ? { fileAttachments: clonedFileAttachments }
          : {}),
        ...(referencedPeerAgentIds && referencedPeerAgentIds.length > 0
          ? { referencedPeerAgentIds }
          : {})
      });
      return;
    }
    ctx.connectProjectStream(targetProjectId);
    try {
      const sendResult = await client.sendSessionPrompt({
        projectId: targetProjectId,
        agentId: targetAgentId,
        prompt,
        runId,
        clientMessageId,
        reasoningEffort,
        executionMode,
        ...(activeAgent?.permissionMode !== undefined
          ? { permissionMode: activeAgent.permissionMode }
          : {}),
        ...(swarmMode ? { swarmMode: true } : {}),
        ...(clonedAttachments && clonedAttachments.length > 0
          ? { attachments: clonedAttachments }
          : {}),
        ...(clonedFileAttachments && clonedFileAttachments.length > 0
          ? { fileAttachments: clonedFileAttachments }
          : {}),
        ...(referencedPeerAgentIds && referencedPeerAgentIds.length > 0
          ? { referencedPeerAgentIds }
          : {})
      });
      if (ctx.isDisposed() || ctx.getClient() !== client) {
        ctx.promptByRunId.delete(runId);
        return;
      }
      if (sendResult && !sendResult.accepted) {
        ctx.promptByRunId.delete(runId);
        const detail = 'A previous turn is still running for this conversation.';
        ctx.setState((prev) => ({
          ...prev,
          messages: prev.messages.filter((m) => m.id !== clientMessageId),
          statusBanner: detail
        }));
      } else if (sendResult?.accepted && sendResult.runId && sendResult.runId !== runId) {
        const serverRunId = sendResult.runId;
        ctx.setState((prev) => ({
          ...prev,
          messages: prev.messages.map((m) =>
            m.id === clientMessageId ? { ...m, runId: serverRunId } : m
          )
        }));
      }
    } catch (err) {
      ctx.promptByRunId.delete(runId);
      if (ctx.isDisposed() || ctx.getClient() !== client) {
        return;
      }
      const detail = err instanceof Error ? err.message : String(err);
      const classified = classifyRunError(detail);
      if (isMidRunSteer) {
        ctx.setState((prev) => ({
          ...prev,
          messages: prev.messages.filter((m) => m.id !== clientMessageId),
          statusBanner: `Failed to steer active run: ${detail}`
        }));
      } else {
        ctx.setState((prev) => ({
          ...prev,
          agents: prev.agents.map((a) =>
            a.agentId === targetAgentId ? { ...a, lifecycleState: 'WAITING' } : a
          ),
          agentActivityById: omitRecordKey(prev.agentActivityById, targetAgentId),
          messages: [
            ...prev.messages,
            {
              id: generateClientId('err'),
              projectId: targetProjectId,
              agentId: targetAgentId,
              runId,
              role: 'system',
              kind: 'error',
              turn: nextTurn,
              text: detail,
              errorDetail: detail,
              isCredentialError: classified.isCredentialError,
              errorCode: classified.errorCode,
              failedPrompt: prompt,
              createdAt: Date.now()
            }
          ],
          statusBanner: `Failed to send prompt: ${detail}`
        }));
        if (classified.errorCode === 'auth_rejected') {
          void ctx.refreshRuntimeSettings();
        }
      }
    }
    return;
  }

  if (!isMidRunSteer) {
    ctx.simulateDemoStreamingTurn(targetProjectId, targetAgentId, nextTurn, prompt, runId);
  }
}

export async function sendChatMessage(
  ctx: WorkbenchStoreContext,
  promptText: string,
  options?: {
    swarmMode?: boolean;
    executionMode?: ExecutionMode;
    attachments?: readonly ChatImageAttachment[];
    fileAttachments?: readonly ChatFileAttachment[];
    referencedPeerAgentIds?: readonly string[];
  }
): Promise<void> {
  return sendPrompt(ctx, promptText, options);
}
