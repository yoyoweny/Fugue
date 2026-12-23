import type { AgentEngineType, MessageOriginEngineType, TokenUsage } from '@fugue/protocol';
import { BUILTIN_DIRECT_MODELS } from '../core/direct';
import { extractArtifactsFromMarkdown, redactDiagnosticText } from '../core/mobile-helpers';
import {
  POCKET_DIRECT_NODE_ID,
  type MobileChatMessage,
  type MobileMessageResponseVersion,
  type StandaloneMobileSession
} from '../core/mobile-types';
import { switchStoreThreadToHostEngine } from './host-thread-bridge';
import { generateShortId } from './selectors';
import { StreamingDeltaBatcher } from './stream-batcher';
import type { MobileStoreInternals } from './types';

function findPrecedingUserIndex(messages: readonly MobileChatMessage[], assistantIndex: number): number {
  for (let i = assistantIndex - 1; i >= 0; i -= 1) {
    const candidate = messages[i];
    if (candidate?.role === 'user' && (candidate.text.trim() || candidate.attachments?.length || candidate.fileAttachments?.length)) {
      return i;
    }
  }
  return -1;
}

function buildVersionFromMessage(msg: MobileChatMessage, fallbackLabel?: string): MobileMessageResponseVersion {
  return {
    id: generateShortId('ver'),
    text: msg.text,
    ...(msg.thinking ? { thinking: msg.thinking } : {}),
    ...(msg.originEngineType ? { originEngineType: msg.originEngineType } : {}),
    ...(msg.originModelId ? { originModelId: msg.originModelId } : {}),
    ...(msg.modelId ? { modelId: msg.modelId } : {}),
    ...(fallbackLabel ? { engineLabel: fallbackLabel } : {}),
    createdAt: msg.completedAt ?? msg.createdAt,
    ...(msg.durationMs !== undefined ? { durationMs: msg.durationMs } : {}),
    ...(msg.thinkingDurationMs !== undefined ? { thinkingDurationMs: msg.thinkingDurationMs } : {}),
    ...(msg.usage ? { usage: msg.usage } : {})
  };
}

function ensureInitialVersions(
  msg: MobileChatMessage,
  fallbackLabel?: string
): MobileMessageResponseVersion[] {
  if (msg.responseVersions && msg.responseVersions.length > 0) {
    return [...msg.responseVersions];
  }
  return [buildVersionFromMessage(msg, fallbackLabel)];
}

/**
 * Non-destructively clones turns `1..k` up to `messageId` into a sibling conversation (`§3`).
 */
export function forkStoreSessionFromMessage(
  store: MobileStoreInternals,
  messageId: string
): StandaloneMobileSession | null {
  const s = store.snapshot;
  const now = store.calibratedNowMs();
  const isPocket = s.selectedNodeId === POCKET_DIRECT_NODE_ID;

  let sourceMessages: MobileChatMessage[] = [];
  let sourceTitle = 'New Conversation';
  let sourceModelId = s.directModels.find((m) => m.enabled)?.modelId ?? BUILTIN_DIRECT_MODELS[0]!.modelId;
  let sourceEngineType: AgentEngineType | undefined;
  let sourceReasoning = s.standaloneSessions[0]?.reasoningEffort ?? 'medium';
  let boundHostId: string | undefined;
  let boundProjectId: string | undefined;

  if (isPocket) {
    const activeSess = store.getActiveStandaloneSession();
    if (!activeSess) return null;
    sourceMessages = activeSess.messages;
    sourceTitle = activeSess.title;
    sourceModelId = activeSess.modelId;
    sourceEngineType = activeSess.engineType;
    sourceReasoning = activeSess.reasoningEffort;
    boundHostId = activeSess.boundHostId;
    boundProjectId = activeSess.boundProjectId;
  } else {
    const cache = s.hostWorkspaces[s.selectedNodeId];
    const agId = cache?.selectedAgentId;
    const projId = cache?.selectedProjectId;
    if (!cache || !agId || !projId) return null;
    sourceMessages = cache.messagesByAgent[agId] ?? [];
    const agent = (cache.agentsByProject[projId] ?? []).find((a) => a.agentId === agId);
    sourceTitle = agent?.displayName ?? 'Fork';
    sourceEngineType = agent?.engineType;
    if (agent?.modelId) sourceModelId = agent.modelId;
    if (agent?.reasoningEffort) sourceReasoning = agent.reasoningEffort;
    boundHostId = s.selectedNodeId;
    boundProjectId = projId;
  }

  const targetIdx = sourceMessages.findIndex((m) => m.id === messageId);
  if (targetIdx < 0) return null;

  const newSessionId = generateShortId('conv');
  const forkedMessages: MobileChatMessage[] = sourceMessages.slice(0, targetIdx + 1).map((m) => ({
    ...m,
    id: generateShortId('msg'),
    agentId: newSessionId,
    streaming: false
  }));

  const forkTitle = sourceTitle.endsWith(' · Fork') ? sourceTitle : `${sourceTitle} · Fork`;
  const forkedSession: StandaloneMobileSession = {
    sessionId: newSessionId,
    title: forkTitle,
    ...(sourceEngineType ? { engineType: sourceEngineType } : {}),
    modelId: sourceModelId,
    reasoningEffort: sourceReasoning,
    messages: forkedMessages,
    artifacts: [],
    diffs: [],
    ...(boundHostId ? { boundHostId } : {}),
    ...(boundProjectId ? { boundProjectId } : {}),
    executionMode: 'pocket-direct',
    transcriptLoaded: true,
    messageCount: forkedMessages.length,
    createdAt: now,
    updatedAt: now
  };

  store.markConversationDirty(newSessionId);
  store.updateSnapshot({
    selectedNodeId: POCKET_DIRECT_NODE_ID,
    standaloneSessions: [forkedSession, ...s.standaloneSessions],
    activeStandaloneSessionId: newSessionId
  });
  return forkedSession;
}

/**
 * Switches between stored response versions (`‹ 1/2 ›` ↔ `‹ 2/2 ›`) on an assistant turn (`§4`).
 */
export function selectStoreAssistantMessageVersion(
  store: MobileStoreInternals,
  messageId: string,
  versionIndex: number
): void {
  const s = store.snapshot;
  const applyToMsg = (m: MobileChatMessage): MobileChatMessage => {
    if (m.id !== messageId || !m.responseVersions || m.responseVersions.length === 0) return m;
    const bounded = Math.max(0, Math.min(m.responseVersions.length - 1, versionIndex));
    const chosen = m.responseVersions[bounded];
    if (!chosen) return m;
    return {
      ...m,
      text: chosen.text,
      thinking: chosen.thinking,
      originEngineType: chosen.originEngineType,
      originModelId: chosen.originModelId,
      modelId: chosen.modelId,
      durationMs: chosen.durationMs,
      thinkingDurationMs: chosen.thinkingDurationMs,
      usage: chosen.usage,
      activeVersionIndex: bounded
    };
  };

  if (s.selectedNodeId === POCKET_DIRECT_NODE_ID) {
    store.updateStandaloneSession(s.activeStandaloneSessionId, (sess) => ({
      ...sess,
      messages: sess.messages.map(applyToMsg),
      updatedAt: store.calibratedNowMs()
    }));
    return;
  }

  const cache = s.hostWorkspaces[s.selectedNodeId];
  const agId = cache?.selectedAgentId;
  if (!cache || !agId) return;
  const nextMsgs = (cache.messagesByAgent[agId] ?? []).map(applyToMsg);
  store.updateSnapshot({
    hostWorkspaces: {
      ...s.hostWorkspaces,
      [s.selectedNodeId]: {
        ...cache,
        messagesByAgent: { ...cache.messagesByAgent, [agId]: nextMsgs }
      }
    }
  });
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
  const baseVersions = ensureInitialVersions(targetMsg);

  if (params.targetType === 'host_engine' && params.engineType) {
    const deviceId = params.deviceId ?? (!isPocket ? s.selectedNodeId : s.hostDevices.find((h) => h.online)?.deviceId);
    if (!deviceId) return;
    const nextOriginType: MessageOriginEngineType = params.engineType;
    if (!isPocket && s.hostWorkspaces[deviceId]?.selectedAgentId) {
      const cache = s.hostWorkspaces[deviceId]!;
      const agId = cache.selectedAgentId!;
      const newVer: MobileMessageResponseVersion = {
        id: generateShortId('ver'),
        text: targetMsg.text,
        originEngineType: nextOriginType,
        engineLabel: params.engineLabel,
        createdAt: store.calibratedNowMs()
      };
      const nextVersions = [...baseVersions, newVer];
      store.updateSnapshot({
        hostWorkspaces: {
          ...s.hostWorkspaces,
          [deviceId]: {
            ...cache,
            messagesByAgent: {
              ...cache.messagesByAgent,
              [agId]: (cache.messagesByAgent[agId] ?? []).map((m) =>
                m.id === params.messageId
                  ? { ...m, responseVersions: nextVersions, activeVersionIndex: nextVersions.length - 1, originEngineType: nextOriginType }
                  : m
              )
            }
          }
        }
      });
    }
    await switchStoreThreadToHostEngine(store, {
      deviceId,
      engineType: params.engineType,
      modelId: params.modelId,
      mode: 'continue'
    });
    await store.sendPrompt(precedingUser.text, {
      ...(precedingUser.attachments ? { attachments: precedingUser.attachments } : {}),
      ...(precedingUser.fileAttachments ? { fileAttachments: precedingUser.fileAttachments } : {}),
      forceImmediate: true
    });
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
    // Switch/fork cleanly into Pocket direct execution if currently viewing a host thread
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
  store.stopActiveRun();
  const sess = store.snapshot.standaloneSessions.find((x) => x.sessionId === sessionId);
  if (!sess) return;

  const abortController = new AbortController();
  store.activeDirectAbortController = abortController;
  const wallStart = store.nowFn();
  const historyForLlm = sess.messages.slice(0, precedingUserIdx + 1).map((m) => ({
    role: m.role,
    text: m.text,
    thinking: m.thinking,
    attachments: m.attachments,
    fileAttachments: m.fileAttachments
  }));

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
    if (abortController.signal.aborted) return;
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
      if (abortController.signal.aborted) break;
      if (chunk.type === 'delta') {
        if (chunk.channel === 'thinking') accThinking += chunk.delta;
        else accText += chunk.delta;
        batcher.enqueue(assistantMsgId, { text: accText, thinking: accThinking });
      } else if (chunk.type === 'usage') {
        latestUsage = chunk.usage;
      }
    }
    batcher.flushAll();
    const wallEnd = store.nowFn();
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
    store.updateStandaloneSession(sessionId, (cur) => ({
      ...cur,
      messages: cur.messages.map((m) =>
        m.id === assistantMsgId
          ? {
              ...m,
              text: accText,
              ...(accThinking ? { thinking: accThinking } : {}),
              streaming: false,
              completedAt: wallEnd,
              durationMs: Math.max(0, wallEnd - wallStart),
              ...(latestUsage ? { usage: latestUsage } : {}),
              responseVersions: nextVersions,
              activeVersionIndex: nextVersions.length - 1
            }
          : m
      ),
      updatedAt: wallEnd
    }));
  } catch (err) {
    if (!abortController.signal.aborted) {
      const detail = redactDiagnosticText(err instanceof Error ? err.message : String(err));
      store.updateStandaloneSession(sessionId, (cur) => ({
        ...cur,
        messages: cur.messages.map((m) =>
          m.id === assistantMsgId ? { ...m, streaming: false, kind: 'error', errorDetail: detail } : m
        ),
        updatedAt: store.nowFn()
      }));
    }
  } finally {
    batcher.cancelAll();
    if (store.activeDirectAbortController === abortController) {
      store.activeDirectAbortController = null;
      store.updateSnapshot({ activeDirectStreaming: false }, false);
    }
  }
}
