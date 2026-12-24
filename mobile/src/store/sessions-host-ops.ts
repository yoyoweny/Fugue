import type { UserChoiceRequest } from '@fugue/protocol';
import { trackApprovalDecision } from '../core/mobile-diagnostics';
import { buildInteractionScopedKey } from '../core/mobile-helpers';
import {
  POCKET_DIRECT_NODE_ID,
  type MobileChatMessage,
  type PendingToolApproval
} from '../core/mobile-types';
import { mirrorPocketTurnToBoundHostWorkspace } from './host-thread-bridge';
import { generateShortId } from './selectors';
import type { MobileStoreInternals, SendPromptOptions } from './types';

function isHostOpStale(store: MobileStoreInternals, startEpoch: number, startUserId: string | undefined): boolean {
  return store.authEpoch !== startEpoch || (Boolean(startUserId) && store.snapshot.authSession?.user?.userId !== startUserId);
}

export async function sendStoreHostRelayPrompt(
  store: MobileStoreInternals,
  deviceId: string,
  prompt: string,
  options: SendPromptOptions | undefined,
  savedTargetKey: string
): Promise<{ queued?: boolean }> {
  const resolvedDeviceId = options?.targetOverride?.deviceId ?? deviceId;
  const cache = store.snapshot.hostWorkspaces[resolvedDeviceId];
  const projectId = options?.targetOverride?.projectId ?? cache?.selectedProjectId;
  const agentId = options?.targetOverride?.agentId ?? cache?.selectedAgentId;

  if (!cache || !projectId || !agentId) {
    store.restoreDraft(savedTargetKey, prompt);
    store.raiseUiError('ERR_RPC_FAILED', store.buildHostErrorParams(resolvedDeviceId), savedTargetKey);
    throw new Error('Select a project and agent on the host computer first.');
  }

  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const isStale = () => isHostOpStale(store, startEpoch, startUserId);
  const lan = store.getLanEndpoint(resolvedDeviceId);
  if (/^\/compact(?:\s+|$)/i.test(prompt)) {
    const focus = prompt.replace(/^\/compact\s*/i, '').trim() || undefined;
    try {
      const rpcParams = { projectId, agentId, ...(focus ? { focus } : {}) };
      if (lan) await store.lanClient.callRpc(lan, 'session.compact', rpcParams);
      else await store.relayClient.callRpc(resolvedDeviceId, 'session.compact', rpcParams);
      return {};
    } catch (err) {
      if (isStale()) return {};
      store.restoreDraft(savedTargetKey, prompt);
      store.raiseUiError(
        store.classifyErrorCode(err, 'ERR_RPC_FAILED'),
        store.buildHostErrorParams(resolvedDeviceId),
        savedTargetKey
      );
      throw err;
    }
  }

  const clientMessageId = generateShortId('cmsg');
  const now = store.nowFn();
  const existingMessages = cache.messagesByAgent[agentId] ?? [];
  const optimisticUserMsg: MobileChatMessage = {
    id: clientMessageId,
    projectId,
    agentId,
    runId: 'pending',
    role: 'user',
    turn: existingMessages.length + 1,
    text: prompt,
    optimistic: true,
    ...(options?.attachments ? { attachments: [...options.attachments] } : {}),
    ...(options?.fileAttachments ? { fileAttachments: [...options.fileAttachments] } : {}),
    ...(options?.referencedPeers && options.referencedPeers.length > 0
      ? { referencedPeers: [...options.referencedPeers] }
      : {}),
    createdAt: now,
    calibratedTsMs: store.calibratedNowMs(),
    sourceDeviceId: store.snapshot.deviceId
  };

  store.updateSnapshot({
    hostWorkspaces: {
      ...store.snapshot.hostWorkspaces,
      [resolvedDeviceId]: {
        ...cache,
        messagesByAgent: {
          ...cache.messagesByAgent,
          [agentId]: [...existingMessages, optimisticUserMsg]
        }
      }
    }
  });

  const isSwarm = options?.swarmMode || /^\/swarm(?:\s+|$)/i.test(prompt);
  const sendParams = {
    projectId,
    agentId,
    prompt,
    clientMessageId,
    ...(options?.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
    ...(isSwarm ? { swarmMode: true } : {}),
    ...(options?.attachments ? { attachments: options.attachments } : {}),
    ...(options?.fileAttachments ? { fileAttachments: options.fileAttachments } : {}),
    ...(options?.referencedPeerAgentIds && options.referencedPeerAgentIds.length > 0
      ? { referencedPeerAgentIds: options.referencedPeerAgentIds }
      : {})
  };

  try {
    const result = lan
      ? await store.lanClient.sendPrompt(lan, sendParams)
      : await store.relayClient.sendPrompt(resolvedDeviceId, sendParams);
    if (isStale()) return {};
    return { queued: result.queued };
  } catch (err) {
    if (isStale()) return {};
    const latestCache = store.snapshot.hostWorkspaces[resolvedDeviceId];
    if (latestCache) {
      store.updateSnapshot({
        hostWorkspaces: {
          ...store.snapshot.hostWorkspaces,
          [resolvedDeviceId]: {
            ...latestCache,
            messagesByAgent: {
              ...latestCache.messagesByAgent,
              [agentId]: (latestCache.messagesByAgent[agentId] ?? []).filter(
                (m) => m.id !== clientMessageId
              )
            }
          }
        }
      });
    }
    store.restoreDraft(savedTargetKey, prompt);
    const code = store.classifyErrorCode(
      err,
      store.isLanNode(resolvedDeviceId) ? 'ERR_LAN_UNREACHABLE' : 'ERR_HOST_OFFLINE'
    );
    store.raiseUiError(code, store.buildHostErrorParams(resolvedDeviceId), savedTargetKey);
    throw err;
  }
}

export function stopStoreActiveRun(store: MobileStoreInternals): void {
  if (
    store.snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID ||
    store.activeDirectAbortController ||
    store.snapshot.activeDirectStreaming
  ) {
    if (store.activeDirectAbortController) {
      store.activeDirectAbortController.abort();
      store.activeDirectAbortController = null;
    }
    const session = store.getActiveStandaloneSession();
    if (session) {
      const now = store.nowFn();
      store.updateStandaloneSession(session.sessionId, (s) => ({
        ...s,
        messages: s.messages.map((m) =>
          m.streaming
            ? {
                ...m,
                streaming: false,
                kind: 'aborted',
                completedAt: now,
                ...(m.startedAt ? { durationMs: Math.max(0, now - m.startedAt) } : {})
              }
            : m
        ),
        updatedAt: now
      }));
      const latest = store.snapshot.standaloneSessions.find((s) => s.sessionId === session.sessionId);
      if (latest) mirrorPocketTurnToBoundHostWorkspace(store, latest);
    }
    store.updateSnapshot({ activeDirectStreaming: false }, false);
    return;
  }

  const deviceId = store.snapshot.selectedNodeId;
  const cache = store.snapshot.hostWorkspaces[deviceId];
  if (!cache?.selectedProjectId || !cache.selectedAgentId) return;
  const { selectedProjectId, selectedAgentId } = cache;
  const now = store.nowFn();

  const updatedAgents = (cache.agentsByProject[selectedProjectId] ?? []).map((a) =>
    a.agentId === selectedAgentId ? { ...a, lifecycleState: 'WAITING' as const } : a
  );
  const updatedMessages = (cache.messagesByAgent[selectedAgentId] ?? []).map((m) =>
    m.streaming
      ? {
          ...m,
          streaming: false,
          kind: 'aborted' as const,
          completedAt: now,
          ...(m.startedAt ? { durationMs: Math.max(0, now - m.startedAt) } : {})
        }
      : m
  );

  store.updateSnapshot({
    hostWorkspaces: {
      ...store.snapshot.hostWorkspaces,
      [deviceId]: {
        ...cache,
        agentsByProject: { ...cache.agentsByProject, [selectedProjectId]: updatedAgents },
        messagesByAgent: { ...cache.messagesByAgent, [selectedAgentId]: updatedMessages }
      }
    }
  });

  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const lan = store.getLanEndpoint(deviceId);
  const abortPromise = lan
    ? store.lanClient.abortSession(lan, { projectId: selectedProjectId, agentId: selectedAgentId })
    : store.relayClient.abortSession(deviceId, {
        projectId: selectedProjectId,
        agentId: selectedAgentId
      });
  void abortPromise.catch((err) => {
    if (isHostOpStale(store, startEpoch, startUserId)) return;
    store.raiseUiError(
      store.classifyErrorCode(err, 'ERR_RPC_FAILED'),
      store.buildHostErrorParams(deviceId)
    );
  });
}

export async function respondStoreToToolApproval(
  store: MobileStoreInternals,
  params: {
    deviceId?: string;
    approval: PendingToolApproval;
    approved: boolean;
    rememberForSession?: boolean;
    feedback?: string;
  }
): Promise<void> {
  const deviceId = params.deviceId ?? store.snapshot.selectedNodeId;
  const { approval } = params;
  const cache = store.snapshot.hostWorkspaces[deviceId];
  if (!cache) throw new Error('Target host workspace is unavailable');
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const isStale = () => isHostOpStale(store, startEpoch, startUserId);

  const prevList = cache.pendingApprovalsByAgent[approval.agentId] ?? [];
  const targetScopedKey =
    approval.scopedKey ??
    buildInteractionScopedKey(approval.projectId, approval.agentId, approval.runId, approval.callId);

  store.updateSnapshot({
    hostWorkspaces: {
      ...store.snapshot.hostWorkspaces,
      [deviceId]: {
        ...cache,
        pendingApprovalsByAgent: {
          ...cache.pendingApprovalsByAgent,
          [approval.agentId]: prevList.filter(
            (item) =>
              (item.scopedKey ??
                buildInteractionScopedKey(item.projectId, item.agentId, item.runId, item.callId)) !==
              targetScopedKey
          )
        }
      }
    }
  });

  const rpcParams = {
    projectId: approval.projectId,
    agentId: approval.agentId,
    runId: approval.runId,
    callId: approval.callId,
    approved: params.approved,
    ...(params.rememberForSession !== undefined
      ? { rememberForSession: params.rememberForSession }
      : {}),
    ...(params.feedback ? { feedback: params.feedback } : {})
  };

  try {
    const lan = store.getLanEndpoint(deviceId);
    if (lan) await store.lanClient.approveTool(lan, rpcParams);
    else await store.relayClient.approveTool(deviceId, rpcParams);
    if (isStale()) return;
    trackApprovalDecision(params.approved, Boolean(params.rememberForSession));
  } catch (err) {
    if (isStale()) return;
    const latest = store.snapshot.hostWorkspaces[deviceId];
    if (latest) {
      store.updateSnapshot({
        hostWorkspaces: {
          ...store.snapshot.hostWorkspaces,
          [deviceId]: {
            ...latest,
            pendingApprovalsByAgent: {
              ...latest.pendingApprovalsByAgent,
              [approval.agentId]: prevList
            }
          }
        }
      });
    }
    store.raiseUiError(store.classifyErrorCode(err, 'ERR_RPC_FAILED'), store.buildHostErrorParams(deviceId));
    throw err;
  }
}

export async function respondStoreToUserChoice(
  store: MobileStoreInternals,
  params: {
    deviceId?: string;
    choice: UserChoiceRequest;
    selectedOptionIds: string[];
    customText?: string;
    cancelled?: boolean;
  }
): Promise<void> {
  const deviceId = params.deviceId ?? store.snapshot.selectedNodeId;
  const { choice } = params;
  const cache = store.snapshot.hostWorkspaces[deviceId];
  if (!cache) throw new Error('Target host workspace is unavailable');
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const isStale = () => isHostOpStale(store, startEpoch, startUserId);

  const prevChoices = cache.pendingChoicesByAgent[choice.agentId] ?? [];
  store.updateSnapshot({
    hostWorkspaces: {
      ...store.snapshot.hostWorkspaces,
      [deviceId]: {
        ...cache,
        pendingChoicesByAgent: {
          ...cache.pendingChoicesByAgent,
          [choice.agentId]: prevChoices.filter((c) => c.callId !== choice.callId)
        }
      }
    }
  });

  const rpcParams = {
    projectId: choice.projectId,
    agentId: choice.agentId,
    runId: choice.runId,
    callId: choice.callId,
    selectedOptionIds: params.selectedOptionIds,
    ...(params.customText ? { customText: params.customText } : {}),
    ...(params.cancelled !== undefined ? { cancelled: params.cancelled } : {})
  };

  try {
    const lan = store.getLanEndpoint(deviceId);
    if (lan) await store.lanClient.answerChoice(lan, rpcParams);
    else await store.relayClient.answerChoice(deviceId, rpcParams);
    if (isStale()) return;
  } catch (err) {
    if (isStale()) return;
    const latest = store.snapshot.hostWorkspaces[deviceId];
    if (latest) {
      store.updateSnapshot({
        hostWorkspaces: {
          ...store.snapshot.hostWorkspaces,
          [deviceId]: {
            ...latest,
            pendingChoicesByAgent: { ...latest.pendingChoicesByAgent, [choice.agentId]: prevChoices }
          }
        }
      });
    }
    store.raiseUiError(store.classifyErrorCode(err, 'ERR_RPC_FAILED'), store.buildHostErrorParams(deviceId));
    throw err;
  }
}
