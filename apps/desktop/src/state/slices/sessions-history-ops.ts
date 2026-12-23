import type {
  AgentForkRpcParams,
  AgentInstanceSummary,
  SessionRewindToMessageRpcResult,
  WorkspaceIsolationMode
} from '@fugue/protocol';
import { generateClientId } from '../helpers/interaction-and-utils';
import { persistedItemsToChatMessages } from '../helpers/message-hydration';
import {
  mergeReasoningEffortsFromAgents,
  omitRecordKey,
  ownRecordGet,
  STORAGE_KEYS,
  withOwnRecordValue,
  writeStoredValue
} from '../helpers/preferences-storage';
import type { ChatTurnMessage } from '../workbench-types';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID } from './types';

export async function rewindToMessage(
  ctx: WorkbenchStoreContext,
  agentId: string,
  messageId: string,
  currentUnsentDraft?: string,
  options?: { restoreFiles?: boolean }
): Promise<SessionRewindToMessageRpcResult | null> {
  if (ctx.isDisposed()) {
    return null;
  }
  const cleanAgentId = agentId.trim();
  const cleanMessageId = messageId.trim();
  if (!cleanAgentId || !cleanMessageId) {
    return null;
  }

  const state = ctx.getState();
  const agent = state.agents.find((a) => a.agentId === cleanAgentId);
  if (!agent) {
    return null;
  }

  if (agent.lifecycleState === 'WORKING' || ownRecordGet(state.agentActivityById, cleanAgentId)) {
    const initialClient = ctx.getClient();
    const wasInitiallyLive = state.connectionMode === 'live' && Boolean(initialClient);
    await ctx.abortActiveRun(cleanAgentId);
    if (ctx.isDisposed() || (wasInitiallyLive && ctx.getClient() !== initialClient)) {
      return null;
    }
  }

  ctx.batcher.flushNow();

  let result: SessionRewindToMessageRpcResult;
  let rewoundMessages: ChatTurnMessage[];

  const latestState = ctx.getState();
  const client = ctx.getClient();
  if (latestState.connectionMode === 'live' && client) {
    result = await client.rewindToMessage({
      agentId: cleanAgentId,
      messageId: cleanMessageId,
      projectId: agent.projectId,
      ...(options?.restoreFiles ? { restoreFiles: true } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return result;
    }
    rewoundMessages = persistedItemsToChatMessages(result.remainingMessages);
  } else {
    const currentAgentMessages =
      ownRecordGet(latestState.messagesByAgent, cleanAgentId) ??
      latestState.messages.filter((m) => m.agentId === cleanAgentId);
    const targetIdx = currentAgentMessages.findIndex(
      (m) => m.id === cleanMessageId && m.role === 'user'
    );
    if (targetIdx === -1) {
      throw new Error(`User message "${cleanMessageId}" not found for rewind.`);
    }
    const targetMsg = currentAgentMessages[targetIdx]!;
    rewoundMessages = currentAgentMessages.slice(0, targetIdx);
    result = {
      agentId: cleanAgentId,
      projectId: agent.projectId,
      removedCount: currentAgentMessages.length - targetIdx,
      rewoundText: targetMsg.text,
      ...(options?.restoreFiles && targetMsg.hasCheckpoint
        ? { filesRestored: true, restoredFileCount: 1 }
        : {}),
      remainingMessages: rewoundMessages.map((msg) => ({
        id: msg.id,
        projectId: msg.projectId,
        agentId: msg.agentId,
        runId: msg.runId ?? 'demo-run',
        ...(msg.modelId ? { modelId: msg.modelId } : {}),
        ...(msg.originEngineType ? { originEngineType: msg.originEngineType } : {}),
        ...(msg.handoffSummary ? { handoffSummary: msg.handoffSummary } : {}),
        ...(msg.peerHandoff ? { peerHandoff: msg.peerHandoff } : {}),
        ...(msg.peerOrigin ? { peerOrigin: msg.peerOrigin } : {}),
        ...(msg.referencedPeers && msg.referencedPeers.length > 0
          ? { referencedPeers: msg.referencedPeers.map((peer) => ({ ...peer })) }
          : {}),
        role: msg.role,
        ...(msg.kind ? { kind: msg.kind } : {}),
        turn: msg.turn,
        ...(msg.thinking ? { thinking: msg.thinking } : {}),
        text: msg.text,
        ...(msg.attachments ? { attachments: msg.attachments } : {}),
        ...(msg.fileAttachments ? { fileAttachments: msg.fileAttachments } : {}),
        ...(msg.hasCheckpoint ? { hasCheckpoint: true } : {}),
        ...(msg.toolSteps ? { toolSteps: msg.toolSteps } : {}),
        createdAt: msg.createdAt
      }))
    };
  }

  if (result.filesRestored && agent.projectId !== GENERAL_PROJECT_ID) {
    void ctx.refreshWorkspaceDiff(cleanAgentId);
  }

  const insertNonce = ctx.nextComposerInsertNonce();
  const draftKey = `agent:${cleanAgentId}`;

  ctx.setState((prev) => {
    // P1-09: Preserve any non-empty unsent draft before replacing the composer with rewoundText.
    const priorUnsentDraft =
      currentUnsentDraft !== undefined
        ? currentUnsentDraft
        : (ownRecordGet(prev.draftsByKey, draftKey) ?? '');
    const shouldPreservePriorDraft =
      priorUnsentDraft.trim().length > 0 &&
      priorUnsentDraft.trim() !== result.rewoundText.trim();

    return {
      ...prev,
      agents: prev.agents.map((a) =>
        a.agentId === cleanAgentId ? { ...a, lifecycleState: 'WAITING' } : a
      ),
      messages: [
        ...prev.messages.filter((m) => m.agentId !== cleanAgentId),
        ...rewoundMessages
      ],
      agentActivityById: omitRecordKey(prev.agentActivityById, cleanAgentId),
      pendingChoicesByAgent: omitRecordKey(prev.pendingChoicesByAgent, cleanAgentId),
      draftsByKey: withOwnRecordValue(prev.draftsByKey, draftKey, result.rewoundText),
      ...(shouldPreservePriorDraft
        ? {
            previousDraftByAgent: withOwnRecordValue(
              prev.previousDraftByAgent,
              cleanAgentId,
              priorUnsentDraft
            )
          }
        : {}),
      composerFocusNonce: prev.composerFocusNonce + 1,
      pendingComposerInsert: {
        agentId: cleanAgentId,
        text: result.rewoundText,
        nonce: insertNonce,
        mode: 'replace'
      },
      statusBanner: ctx.preferChineseLocale()
        ? '已撤回至该消息，可重新编辑发送。'
        : 'Rewound conversation to this message for editing.'
    };
  });

  return result;
}

export async function forkAgent(
  ctx: WorkbenchStoreContext,
  agentId: string,
  options?:
    | string
    | {
        upToMessageId?: string;
        lastMessageId?: string;
        runId?: string;
        isolationMode?: WorkspaceIsolationMode;
        displayName?: string;
      }
): Promise<AgentInstanceSummary | null> {
  if (ctx.isDisposed()) {
    return null;
  }
  const cleanAgentId = agentId.trim();
  if (!cleanAgentId) {
    return null;
  }
  const state = ctx.getState();
  const source = state.agents.find((a) => a.agentId === cleanAgentId);
  if (!source) {
    return null;
  }

  const rawUpToMessageId =
    typeof options === 'string'
      ? options.trim() || undefined
      : options?.upToMessageId?.trim() || undefined;
  const explicitLastMessageId =
    typeof options === 'object' ? options?.lastMessageId?.trim() || undefined : undefined;
  const explicitRunId =
    typeof options === 'object' ? options?.runId?.trim() || undefined : undefined;
  const isolationMode = typeof options === 'object' ? options?.isolationMode : undefined;
  const displayName =
    typeof options === 'object' && options?.displayName
      ? options.displayName.trim() || undefined
      : undefined;

  // P1-08: When forking a merged multi-turn assistant bubble, always advance the cutoff
  // to `lastMessageId` so tool-using final answers are never truncated.
  const sourceMessages =
    ownRecordGet(state.messagesByAgent, cleanAgentId) ??
    state.messages.filter((m) => m.agentId === cleanAgentId);
  const matchedBubble = rawUpToMessageId
    ? sourceMessages.find(
        (m) => m.id === rawUpToMessageId || m.lastMessageId === rawUpToMessageId
      )
    : undefined;
  const resolvedLastMessageId = explicitLastMessageId ?? matchedBubble?.lastMessageId;
  const resolvedRunId = explicitRunId ?? matchedBubble?.runId;
  const effectiveUpToMessageId = resolvedLastMessageId ?? rawUpToMessageId;

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const rpcParams: AgentForkRpcParams = {
      agentId: cleanAgentId,
      ...(effectiveUpToMessageId ? { upToMessageId: effectiveUpToMessageId } : {}),
      ...(resolvedLastMessageId ? { lastMessageId: resolvedLastMessageId } : {}),
      ...(resolvedRunId ? { runId: resolvedRunId } : {}),
      ...(isolationMode ? { isolationMode } : {}),
      ...(displayName ? { displayName } : {})
    };
    const forked = await client.forkAgent(rpcParams);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return forked;
    }
    const nextEffortMap = mergeReasoningEffortsFromAgents(
      ctx.getState().reasoningEffortByAgent,
      [forked]
    );
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));

    ctx.setState((prev) => ({
      ...prev,
      agents: [...prev.agents.filter((a) => a.agentId !== forked.agentId), forked],
      reasoningEffortByAgent: nextEffortMap,
      newChatDraft: null,
      activeMainView: 'chat',
      activeTab: 'chat',
      activeProjectId: forked.projectId === GENERAL_PROJECT_ID ? '' : forked.projectId,
      activeAgentId: forked.agentId,
      statusBanner: ctx.preferChineseLocale()
        ? `已分叉新对话「${forked.displayName}」。`
        : `Forked conversation "${forked.displayName}".`
    }));

    await ctx.hydrateAgentHistory(forked.projectId, forked.agentId);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return forked;
    }
    if (ctx.getActiveStreamProjectId() !== forked.projectId) {
      ctx.connectProjectStream(forked.projectId);
    }
    return forked;
  }

  // Demo mode fallback: clone source agent and messages up to `effectiveUpToMessageId`
  const forkedId = generateClientId('agent');
  const forkSuffix = ctx.preferChineseLocale() ? ' (分支)' : ' (Fork)';
  const forked: AgentInstanceSummary = {
    ...source,
    agentId: forkedId,
    displayName: displayName || `${source.displayName}${forkSuffix}`,
    isolationMode: isolationMode ?? 'shared_tree',
    lifecycleState: 'WAITING',
    createdAt: Date.now()
  };

  let sliceEnd = sourceMessages.length;
  if (effectiveUpToMessageId) {
    const matchIdx = sourceMessages.findIndex(
      (m) =>
        m.id === effectiveUpToMessageId ||
        m.lastMessageId === effectiveUpToMessageId ||
        (rawUpToMessageId !== undefined && m.id === rawUpToMessageId)
    );
    if (matchIdx !== -1) {
      sliceEnd = matchIdx + 1;
    }
  }
  const clonedMessages: ChatTurnMessage[] = sourceMessages.slice(0, sliceEnd).map((msg, idx) => ({
    ...msg,
    id: `${forkedId}-msg-${idx + 1}`,
    agentId: forkedId,
    streaming: false
  }));

  const nextEffortMap = mergeReasoningEffortsFromAgents(
    ctx.getState().reasoningEffortByAgent,
    [forked]
  );
  writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));

  ctx.setState((prev) => ({
    ...prev,
    agents: [...prev.agents, forked],
    messages: [...prev.messages, ...clonedMessages],
    reasoningEffortByAgent: nextEffortMap,
    newChatDraft: null,
    activeMainView: 'chat',
    activeTab: 'chat',
    activeProjectId: forked.projectId === GENERAL_PROJECT_ID ? '' : forked.projectId,
    activeAgentId: forked.agentId,
    statusBanner: ctx.preferChineseLocale()
      ? `已分叉新对话「${forked.displayName}」。`
      : `Forked conversation "${forked.displayName}".`
  }));

  return forked;
}
