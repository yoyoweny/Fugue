import type { AgentEngineType, MessageOriginEngineType, TokenUsage } from '@fugue/protocol';
import { BUILTIN_DIRECT_MODELS } from '../core/direct';
import { extractArtifactsFromMarkdown, redactDiagnosticText } from '../core/mobile-helpers';
import {
  type MobileChatMessage,
  type MobileMessageResponseVersion,
  POCKET_DIRECT_NODE_ID
} from '../core/mobile-types';
import {
  applyHostRetrySendFailure,
  clearHostRetryBinding,
  prepareHostRetryTargetMessages,
  registerHostRetryBinding,
  replaceHostAgentMessagesSnapshot
} from './host-retry-registry';
import { switchStoreThreadToHostEngine } from './host-thread-bridge';
import { buildReferencedPeersFallbackDirective } from './peer-fallback-context';
import { generateShortId } from './selectors';
import {
  enqueueSyncedRetryVersion,
  recordFailedDirectRetry,
  restorePreviousVersionOnAbort
} from './sessions-retry-helpers';
import {
  ensureInitialVersions,
  findPrecedingUserIndex,
  forkStoreSessionFromMessage
} from './sessions-turn-actions';
import { StreamingDeltaBatcher } from './stream-batcher';
import type { MobileStoreInternals } from './types';

function isRetryAuthStale(
  store: MobileStoreInternals,
  startEpoch: number,
  startUserId: string | undefined
): boolean {
  return (
    store.authEpoch !== startEpoch ||
    (Boolean(startUserId) && store.snapshot.authSession?.user?.userId !== startUserId)
  );
}

export interface RetryAssistantEngineParams {
  messageId: string;
  targetType: 'direct' | 'host_engine';
  modelId?: string;
  deviceId?: string;
  engineType?: AgentEngineType;
  engineLabel?: string;
}

/**
 * Re-runs the preceding user prompt in-place with a chosen engine/model without duplicating user bubbles,
 * preserving prior versions in `responseVersions` for side-by-side flipping (`§4`).
 */
export async function retryStoreAssistantTurnWithEngine(
  store: MobileStoreInternals,
  params: RetryAssistantEngineParams
): Promise<void> {
  const s = store.snapshot;
  const isPocket = s.selectedNodeId === POCKET_DIRECT_NODE_ID;

  let activeMessages: MobileChatMessage[] = [];
  if (isPocket) {
    activeMessages = store.getActiveStandaloneSession()?.messages ?? [];
  } else {
    const cache = s.hostWorkspaces[s.selectedNodeId];
    const agId = cache?.selectedAgentId;
    activeMessages = agId ? (cache?.messagesByAgent[agId] ?? []) : [];
  }

  const targetIdx = activeMessages.findIndex((m) => m.id === params.messageId && m.role === 'assistant');
  if (targetIdx < 0) return;
  const userIdx = findPrecedingUserIndex(activeMessages, targetIdx);
  if (userIdx < 0) return;
  const targetMsg = activeMessages[targetIdx]!;
  const precedingUser = activeMessages[userIdx]!;
  const rawBaseVersions = ensureInitialVersions(targetMsg);
  const nonFailed = rawBaseVersions.filter((v) => !v.failedDetail);
  const baseVersions = nonFailed.length > 0 ? nonFailed : rawBaseVersions;

  if (params.targetType === 'host_engine' && params.engineType) {
    const deviceId = params.deviceId ?? (!isPocket ? s.selectedNodeId : s.hostDevices.find((h) => h.online)?.deviceId);
    if (!deviceId) return;
    const activeStandalone = isPocket ? store.getActiveStandaloneSession() : undefined;
    const isBoundToTargetHost = Boolean(
      isPocket && activeStandalone?.boundHostId === deviceId && activeStandalone?.boundAgentId
    );
    const nextOriginType: MessageOriginEngineType = params.engineType;
    const startEpoch = store.authEpoch;
    const startUserId = store.snapshot.authSession?.user?.userId;
    const isStale = () => isRetryAuthStale(store, startEpoch, startUserId);
    await switchStoreThreadToHostEngine(store, {
      deviceId,
      engineType: params.engineType,
      modelId: params.modelId,
      mode: isPocket && !isBoundToTargetHost ? 'new' : 'continue'
    });
    if (isStale()) return;

    const refreshedCache = store.snapshot.hostWorkspaces[deviceId];
    const projId = refreshedCache?.selectedProjectId;
    const agId = refreshedCache?.selectedAgentId;
    if (!refreshedCache || !projId || !agId) return;

    const currentMsgs = refreshedCache.messagesByAgent[agId] ?? [];
    const clientMessageId = generateShortId('retrycmsg');
    const { resolvedTargetId, updatedMsgs } = prepareHostRetryTargetMessages({
      currentMsgs,
      projectId: projId,
      agentId: agId,
      targetMsgId: params.messageId,
      targetTurn: targetMsg.turn,
      clientMessageId,
      precedingUser,
      baseVersions,
      nextOriginType,
      modelId: params.modelId,
      isPocketOrigin: isPocket,
      now: store.nowFn()
    });

    registerHostRetryBinding(store, {
      sourceDeviceId: deviceId,
      agentId: agId,
      targetMsgId: resolvedTargetId,
      clientMessageId,
      baseVersions,
      engineType: params.engineType,
      modelId: params.modelId,
      engineLabel: params.engineLabel
    });

    replaceHostAgentMessagesSnapshot(store, deviceId, agId, updatedMsgs);

    const lan = store.getLanEndpoint(deviceId);
    const sendParams = {
      projectId: projId,
      agentId: agId,
      prompt: precedingUser.text,
      clientMessageId,
      ...(precedingUser.attachments ? { attachments: precedingUser.attachments } : {}),
      ...(precedingUser.fileAttachments ? { fileAttachments: precedingUser.fileAttachments } : {}),
      ...(precedingUser.referencedPeers?.length
        ? { referencedPeerAgentIds: precedingUser.referencedPeers.map((p) => p.agentId) }
        : {})
    };
    try {
      if (lan) await store.lanClient.sendPrompt(lan, sendParams);
      else await store.relayClient.sendPrompt(deviceId, sendParams);
      if (isStale()) return;
    } catch (err) {
      if (isStale()) return;
      clearHostRetryBinding(store, deviceId, agId);
      const detail = redactDiagnosticText(err instanceof Error ? err.message : String(err));
      store.recordLog(lan ? 'lan' : 'relay', 'warn', 'Host engine retry failed', detail);
      const latestCache = store.snapshot.hostWorkspaces[deviceId];
      if (latestCache) {
        const recoveredMsgs = applyHostRetrySendFailure(latestCache.messagesByAgent[agId] ?? [], {
          targetMsgId: resolvedTargetId,
          baseVersions,
          engineType: params.engineType,
          modelId: params.modelId,
          engineLabel: params.engineLabel,
          detail,
          now: store.nowFn()
        });
        replaceHostAgentMessagesSnapshot(store, deviceId, agId, recoveredMsgs);
      }
    }
    return;
  }

  const modelSpec =
    store.snapshot.directModels.find((m) => m.modelId === params.modelId) ??
    BUILTIN_DIRECT_MODELS[0]!;
  const credential = store.snapshot.directCredentials[modelSpec.slotId];
  if (!credential || !credential.apiKey.trim()) {
    store.raiseUiError('ERR_MISSING_API_KEY', {
      provider: modelSpec.slotId,
      modelName: modelSpec.displayName
    });
    throw new Error(`Missing API key for ${modelSpec.displayName}`);
  }

  if (!isPocket) {
    const forked = forkStoreSessionFromMessage(store, params.messageId);
    if (!forked) return;
    const forkedMsg = forked.messages[forked.messages.length - 1];
    if (!forkedMsg) return;
    await runInPlaceDirectRetry(store, forked.sessionId, forkedMsg.id, userIdx, ensureInitialVersions(forkedMsg), modelSpec, credential);
    return;
  }

  const sessId = store.snapshot.activeStandaloneSessionId;
  await runInPlaceDirectRetry(store, sessId, params.messageId, userIdx, baseVersions, modelSpec, credential);
}

async function runInPlaceDirectRetry(
  store: MobileStoreInternals,
  sessionId: string,
  assistantMsgId: string,
  precedingUserIdx: number,
  baseVersions: MobileMessageResponseVersion[],
  modelSpec: (typeof BUILTIN_DIRECT_MODELS)[number],
  credential: NonNullable<MobileStoreInternals['snapshot']['directCredentials'][keyof MobileStoreInternals['snapshot']['directCredentials']]>
): Promise<void> {
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const isStale = () =>
    isRetryAuthStale(store, startEpoch, startUserId) || store.deletedConversationIds.has(sessionId);

  store.stopActiveRun();
  if (isStale()) return;
  const sess = store.snapshot.standaloneSessions.find((x) => x.sessionId === sessionId);
  if (!sess) return;

  const abortController = new AbortController();
  store.activeDirectAbortController = abortController;
  const wallStart = store.nowFn();
  const historyForLlm = sess.messages.slice(0, precedingUserIdx + 1).map((m, idx) => {
    const peerContextDirective =
      idx === precedingUserIdx && m.role === 'user' && m.referencedPeers?.length
        ? buildReferencedPeersFallbackDirective(
            store,
            m.referencedPeers.map((p) => p.agentId)
          )
        : undefined;
    return {
      role: m.role,
      text: m.text,
      thinking: m.thinking,
      attachments: m.attachments,
      fileAttachments: m.fileAttachments,
      ...(peerContextDirective ? { peerContextDirective } : {})
    };
  });

  store.updateSnapshot({ activeDirectStreaming: true }, false);
  store.updateStandaloneSession(sessionId, (cur) => ({
    ...cur,
    modelId: modelSpec.modelId,
    messages: cur.messages.map((m) =>
      m.id === assistantMsgId
        ? {
            ...m,
            text: '',
            thinking: undefined,
            kind: undefined,
            errorDetail: undefined,
            retryStatusNotice: undefined,
            streaming: true,
            originEngineType: 'direct',
            originModelId: modelSpec.modelId,
            modelId: modelSpec.modelId,
            responseVersions: baseVersions,
            activeVersionIndex: baseVersions.length - 1
          }
        : m
    ),
    updatedAt: wallStart
  }));

  let accText = '';
  let accThinking = '';
  let latestUsage: TokenUsage | undefined;
  const batcher = new StreamingDeltaBatcher<{ text: string; thinking: string }>((_k, p) => {
    if (abortController.signal.aborted || isStale()) return;
    const extracted = extractArtifactsFromMarkdown(p.text, assistantMsgId, store.nowFn());
    store.updateStandaloneSession(sessionId, (cur) => ({
      ...cur,
      messages: cur.messages.map((m) =>
        m.id === assistantMsgId ? { ...m, text: p.text, ...(p.thinking ? { thinking: p.thinking } : {}) } : m
      ),
      artifacts: [...cur.artifacts.filter((a) => a.messageId !== assistantMsgId), ...extracted],
      updatedAt: store.nowFn()
    }));
  });

  try {
    for await (const chunk of store.directClient.streamChat({
      model: modelSpec,
      credential,
      messages: historyForLlm,
      reasoningEffort: sess.reasoningEffort,
      signal: abortController.signal
    })) {
      if (abortController.signal.aborted || isStale()) break;
      if (chunk.type === 'delta') {
        if (chunk.channel === 'thinking') accThinking += chunk.delta;
        else accText += chunk.delta;
        batcher.enqueue(assistantMsgId, { text: accText, thinking: accThinking });
      } else if (chunk.type === 'usage') {
        latestUsage = chunk.usage;
      }
    }
    if (isStale()) return;
    batcher.flushAll();
    const wallEnd = store.nowFn();
    if (abortController.signal.aborted && !accText.trim()) {
      restorePreviousVersionOnAbort(store, sessionId, assistantMsgId, baseVersions, wallEnd);
      return;
    }

    const newVersion: MobileMessageResponseVersion = {
      id: generateShortId('ver'),
      text: accText,
      ...(accThinking ? { thinking: accThinking } : {}),
      originEngineType: 'direct',
      originModelId: modelSpec.modelId,
      modelId: modelSpec.modelId,
      engineLabel: modelSpec.displayName,
      createdAt: wallEnd,
      durationMs: Math.max(0, wallEnd - wallStart),
      ...(latestUsage ? { usage: latestUsage } : {})
    };
    const nextVersions = [...baseVersions, newVersion];
    let updatedAssistant: MobileChatMessage | undefined;
    store.updateStandaloneSession(sessionId, (cur) => {
      const nextMsgs = cur.messages.map((m) => {
        if (m.id !== assistantMsgId) return m;
        updatedAssistant = {
          ...m,
          text: accText,
          ...(accThinking ? { thinking: accThinking } : {}),
          streaming: false,
          kind: undefined,
          errorDetail: undefined,
          retryStatusNotice: undefined,
          completedAt: wallEnd,
          durationMs: Math.max(0, wallEnd - wallStart),
          ...(latestUsage ? { usage: latestUsage } : {}),
          responseVersions: nextVersions,
          activeVersionIndex: nextVersions.length - 1
        };
        return updatedAssistant;
      });
      return { ...cur, messages: nextMsgs, updatedAt: wallEnd };
    });
    enqueueSyncedRetryVersion(store, sessionId, updatedAssistant, wallEnd);
  } catch (err) {
    if (isStale()) return;
    if (!abortController.signal.aborted) {
      recordFailedDirectRetry(store, sessionId, assistantMsgId, baseVersions, modelSpec, err);
    } else if (!accText.trim()) {
      restorePreviousVersionOnAbort(store, sessionId, assistantMsgId, baseVersions, store.nowFn());
    }
  } finally {
    batcher.cancelAll();
    if (store.activeDirectAbortController === abortController) {
      store.activeDirectAbortController = null;
      if (!isStale()) {
        store.updateSnapshot({ activeDirectStreaming: false }, false);
      }
    }
  }
}
