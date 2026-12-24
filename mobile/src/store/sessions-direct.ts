import type { TokenUsage } from '@fugue/protocol';
import { BUILTIN_DIRECT_MODELS } from '../core/direct';
import { extractArtifactsFromMarkdown, redactDiagnosticText } from '../core/mobile-helpers';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type MobileChatMessage,
  type StandaloneMobileSession
} from '../core/mobile-types';
import { mirrorPocketTurnToBoundHostWorkspace } from './host-thread-bridge';
import { buildReferencedPeersFallbackDirective } from './peer-fallback-context';
import { preparePocketDirectHandoff } from './pocket-handoff';
import { generateShortId } from './selectors';
import { StreamingDeltaBatcher } from './stream-batcher';
import { serializeMobileMessageForSync } from './sync-message-mapper';
import { buildDeterministicMobileStateCard } from './sync-state-plan';
import type { MobileStoreInternals, SendPromptOptions } from './types';

function buildPocketSystemInstruction(
  store: MobileStoreInternals,
  extraDirective?: string,
  handoffContextMarkdown?: string
): string {
  const parts: string[] = [
    'You are Fugue Go, a concise, high-precision mobile engineering & creative assistant.'
  ];
  if (store.snapshot.globalMemory.trim()) {
    parts.push(`<global_memory>\n${store.snapshot.globalMemory.trim()}\n</global_memory>`);
  }
  const enabledSkills = store.snapshot.globalSkills.filter((s) => s.enabled);
  if (enabledSkills.length > 0) {
    const skillBlock = enabledSkills.map((s) => `### ${s.name}\n${s.content.trim()}`).join('\n\n');
    parts.push(`<enabled_skills>\n${skillBlock}\n</enabled_skills>`);
  }
  if (handoffContextMarkdown?.trim()) {
    parts.push(`<conversation_handoff_context>\n${handoffContextMarkdown.trim()}\n</conversation_handoff_context>`);
  }
  if (extraDirective) parts.push(extraDirective);
  return parts.join('\n\n');
}

export async function sendStorePocketDirectPrompt(
  store: MobileStoreInternals,
  prompt: string,
  options: SendPromptOptions | undefined,
  savedTargetKey: string,
  explicitSessionId?: string
): Promise<void> {
  const resolvedId = explicitSessionId ?? store.snapshot.activeStandaloneSessionId;
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const isPromptScopeStale = (): boolean =>
    store.authEpoch !== startEpoch ||
    store.snapshot.authSession?.user?.userId !== startUserId ||
    store.deletedConversationIds.has(resolvedId);

  await store.ensureConversationLoaded(resolvedId);
  if (isPromptScopeStale()) return;
  const session =
    store.snapshot.standaloneSessions.find((s) => s.sessionId === resolvedId) ??
    store.getActiveStandaloneSession();
  if (!session) throw new Error('No active standalone session');

  if (prompt.startsWith('/compact')) {
    const now = store.calibratedNowMs();
    const kept = session.messages.slice(-4);
    const isZh = store.resolveEffectiveLocale() === 'zh-CN';
    const compactSummary = isZh
      ? `上下文已压缩（保留最近 ${kept.length} 轮对话）`
      : `Context compacted (kept recent ${kept.length} turns).`;
    const summaryNote: MobileChatMessage = {
      id: generateShortId('sys'),
      projectId: session.boundProjectId ?? GENERAL_WORKSPACE_PROJECT_ID,
      agentId: session.sessionId,
      runId: generateShortId('compact'),
      role: 'system',
      turn: kept.length + 1,
      text: compactSummary,
      createdAt: now,
      calibratedTsMs: now
    };
    const nextCard = buildDeterministicMobileStateCard(
      { ...session, messages: [...kept, summaryNote] },
      now
    );
    store.updateStandaloneSession(session.sessionId, (s) => ({
      ...s,
      messages: [...kept, summaryNote],
      stateCard: nextCard,
      updatedAt: now
    }));
    return;
  }

  const modelSpec =
    store.snapshot.directModels.find((m) => m.modelId === session.modelId) ??
    BUILTIN_DIRECT_MODELS[0]!;
  const credential = store.snapshot.directCredentials[modelSpec.slotId];

  if (!credential || !credential.apiKey.trim()) {
    store.restoreDraft(savedTargetKey, prompt);
    store.raiseUiError(
      'ERR_MISSING_API_KEY',
      { provider: modelSpec.slotId, modelName: modelSpec.displayName },
      savedTargetKey
    );
    throw new Error(`Missing API key for ${modelSpec.displayName}`);
  }

  if (store.activeDirectAbortController) {
    store.activeDirectAbortController.abort();
    store.activeDirectAbortController = null;
    // Mark any prior streaming message finalized immediately so aborted steer runs never spin endlessly.
    store.updateStandaloneSession(session.sessionId, (s) => ({
      ...s,
      messages: s.messages.map((m) =>
        m.streaming ? { ...m, streaming: false, completedAt: store.nowFn() } : m
      ),
      updatedAt: store.nowFn()
    }));
  }

  const handoffResult = preparePocketDirectHandoff({
    session,
    shareCrossEngineMemory: store.snapshot.shareCrossEngineMemory
  });

  const userTs = store.calibratedNowMs();
  const wallStart = store.nowFn();
  const runId = generateShortId('drun');
  const nextTurn = session.messages.length + 1;
  const isPlanSlash = /^\/plan(?:\s+|$)/i.test(prompt);
  const cleanedUserPrompt = isPlanSlash ? prompt.replace(/^\/plan\s*/i, '').trim() || prompt : prompt;
  const projectScopeId = session.boundProjectId ?? GENERAL_WORKSPACE_PROJECT_ID;

  const latestSessionAfterAbort =
    store.snapshot.standaloneSessions.find((s) => s.sessionId === resolvedId) ?? session;
  const userMsg: MobileChatMessage = {
    id: generateShortId('umsg'),
    projectId: projectScopeId,
    agentId: session.sessionId,
    runId,
    role: 'user',
    turn: latestSessionAfterAbort.messages.length + 1,
    text: prompt,
    ...(options?.attachments ? { attachments: [...options.attachments] } : {}),
    ...(options?.fileAttachments ? { fileAttachments: [...options.fileAttachments] } : {}),
    ...(options?.referencedPeers && options.referencedPeers.length > 0
      ? { referencedPeers: [...options.referencedPeers] }
      : {}),
    modelId: modelSpec.modelId,
    originEngineType: 'direct',
    originModelId: modelSpec.modelId,
    createdAt: userTs,
    calibratedTsMs: userTs,
    sourceDeviceId: store.snapshot.deviceId
  };

  const assistantMsgId = generateShortId('amsg');
  const assistantPlaceholder: MobileChatMessage = {
    id: assistantMsgId,
    projectId: projectScopeId,
    agentId: session.sessionId,
    runId,
    role: 'assistant',
    turn: nextTurn,
    text: '',
    thinking: '',
    streaming: true,
    startedAt: wallStart,
    modelId: modelSpec.modelId,
    originEngineType: 'direct',
    originModelId: modelSpec.modelId,
    ...(handoffResult.handoffSummary ? { handoffSummary: handoffResult.handoffSummary } : {}),
    createdAt: userTs + 1,
    calibratedTsMs: userTs + 1,
    sourceDeviceId: store.snapshot.deviceId
  };

  const nextTitle =
    latestSessionAfterAbort.messages.length === 0 && cleanedUserPrompt
      ? cleanedUserPrompt.slice(0, 40)
      : latestSessionAfterAbort.title;

  const updatedSessionAfterUser: StandaloneMobileSession = {
    ...latestSessionAfterAbort,
    title: nextTitle,
    executionMode: 'pocket-direct',
    messages: [...latestSessionAfterAbort.messages, userMsg, assistantPlaceholder],
    updatedAt: userTs
  };

  store.updateStandaloneSession(session.sessionId, () => updatedSessionAfterUser);
  store.updateSnapshot({ activeDirectStreaming: true }, false);
  mirrorPocketTurnToBoundHostWorkspace(store, updatedSessionAfterUser);

  store.syncedLocalMessageIds.add(userMsg.id);
  store.recordLocalLwwAndEnqueue({
    itemKind: 'conversation_meta',
    itemKey: session.sessionId,
    payload: store.buildConversationMetaPayload(updatedSessionAfterUser, userTs),
    calibratedTsMs: userTs
  });
  store.enqueueConversationEvent({
    eventId: userMsg.id,
    conversationId: session.sessionId,
    eventType: 'message.user',
    calibratedTsMs: userTs,
    payload: serializeMobileMessageForSync({
      msg: userMsg,
      conversationId: session.sessionId,
      deviceId: store.snapshot.deviceId,
      originEngineTypeFallback: 'direct'
    })
  });

  const abortController = new AbortController();
  store.activeDirectAbortController = abortController;

  const peerIdsForFallback = options?.referencedPeerAgentIds?.length
    ? options.referencedPeerAgentIds
    : options?.referencedPeers?.map((p) => p.agentId);
  const peerContextBlock = buildReferencedPeersFallbackDirective(store, peerIdsForFallback);

  const historyForLlm = [...session.messages, { ...userMsg, text: cleanedUserPrompt }].map(
    (m, idx, arr) => ({
      role: m.role,
      text: m.text,
      thinking: m.thinking,
      attachments: m.attachments,
      fileAttachments: m.fileAttachments,
      ...(idx === arr.length - 1 && m.role === 'user' && peerContextBlock
        ? { peerContextDirective: peerContextBlock }
        : {})
    })
  );

  const planDirective = isPlanSlash
    ? 'The user invoked /plan. First present a clear, structured step-by-step plan with concise trade-offs before implementation.'
    : undefined;

  let completedNaturally = false;

  const deltaBatcher = new StreamingDeltaBatcher<{ text: string; thinking: string }>(
    (_key, payload) => {
      if (abortController.signal.aborted || isPromptScopeStale()) return;
      const extracted = extractArtifactsFromMarkdown(payload.text, assistantMsgId, store.nowFn());
      store.updateStandaloneSession(session.sessionId, (s) => {
        const otherArtifacts = s.artifacts.filter((a) => a.messageId !== assistantMsgId);
        return {
          ...s,
          messages: s.messages.map((m) =>
            m.id === assistantMsgId
              ? { ...m, text: payload.text, ...(payload.thinking ? { thinking: payload.thinking } : {}) }
              : m
          ),
          artifacts: [...otherArtifacts, ...extracted],
          updatedAt: store.nowFn()
        };
      });
    }
  );

  try {
    let accText = '';
    let accThinking = '';
    let thinkingStartedAt: number | undefined;
    let thinkingEndedAt: number | undefined;
    let latestUsage: TokenUsage | undefined;

    for await (const chunk of store.directClient.streamChat({
      model: modelSpec,
      credential,
      messages: historyForLlm,
      systemInstruction: buildPocketSystemInstruction(
        store,
        planDirective,
        handoffResult.injectedContextMarkdown
      ),
      reasoningEffort: options?.reasoningEffort ?? session.reasoningEffort,
      signal: abortController.signal
    })) {
      if (abortController.signal.aborted || isPromptScopeStale()) break;
      if (chunk.type === 'delta') {
        if (chunk.channel === 'thinking') {
          if (thinkingStartedAt === undefined) thinkingStartedAt = store.nowFn();
          accThinking += chunk.delta;
        } else {
          if (thinkingStartedAt !== undefined && thinkingEndedAt === undefined) {
            thinkingEndedAt = store.nowFn();
          }
          accText += chunk.delta;
        }
        deltaBatcher.enqueue(assistantMsgId, { text: accText, thinking: accThinking });
      } else if (chunk.type === 'usage') {
        latestUsage = chunk.usage;
      }
    }

    deltaBatcher.flushAll();

    if (!abortController.signal.aborted && !isPromptScopeStale()) {
      completedNaturally = true;
      const wallEnd = store.nowFn();
      const doneCalibratedTs = Math.max(userTs + 1, store.calibratedNowMs());
      const durationMs = Math.max(0, wallEnd - wallStart);
      const thinkingDurationMs =
        thinkingStartedAt !== undefined
          ? Math.max(0, (thinkingEndedAt ?? wallEnd) - thinkingStartedAt)
          : undefined;
      const finalArtifacts = extractArtifactsFromMarkdown(accText, assistantMsgId, wallEnd);

      let nextStateCard = session.stateCard;
      store.updateStandaloneSession(session.sessionId, (s) => {
        const otherArtifacts = s.artifacts.filter((a) => a.messageId !== assistantMsgId);
        const finalizedMsgs = s.messages.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                streaming: false,
                completedAt: wallEnd,
                durationMs,
                ...(thinkingDurationMs !== undefined ? { thinkingDurationMs } : {}),
                ...(latestUsage ? { usage: latestUsage } : {}),
                calibratedTsMs: doneCalibratedTs
              }
            : m
        );
        const draftUpdated: StandaloneMobileSession = {
          ...s,
          executionMode: 'pocket-direct',
          messages: finalizedMsgs,
          artifacts: [...otherArtifacts, ...finalArtifacts],
          updatedAt: doneCalibratedTs
        };
        nextStateCard = buildDeterministicMobileStateCard(draftUpdated, doneCalibratedTs);
        return { ...draftUpdated, stateCard: nextStateCard };
      });

      store.syncedLocalMessageIds.add(assistantMsgId);
      const latestSession = store.snapshot.standaloneSessions.find(
        (s) => s.sessionId === session.sessionId
      );
      if (latestSession) {
        mirrorPocketTurnToBoundHostWorkspace(store, latestSession);
        store.recordLocalLwwAndEnqueue({
          itemKind: 'conversation_meta',
          itemKey: session.sessionId,
          payload: store.buildConversationMetaPayload(latestSession, doneCalibratedTs),
          calibratedTsMs: doneCalibratedTs
        });
        if (nextStateCard) {
          store.recordLocalLwwAndEnqueue({
            itemKind: 'conversation_state',
            itemKey: `card:${session.sessionId}`,
            payload: { conversationId: session.sessionId, card: nextStateCard },
            calibratedTsMs: doneCalibratedTs
          });
        }
      }
      const finalizedAssistant = latestSession?.messages.find((m) => m.id === assistantMsgId);
      store.enqueueConversationEvent({
        eventId: assistantMsgId,
        conversationId: session.sessionId,
        eventType: 'message.assistant_result',
        calibratedTsMs: doneCalibratedTs,
        payload: finalizedAssistant
          ? serializeMobileMessageForSync({
              msg: finalizedAssistant,
              conversationId: session.sessionId,
              deviceId: store.snapshot.deviceId,
              originEngineTypeFallback: 'direct'
            })
          : {
              messageId: assistantMsgId,
              conversationId: session.sessionId,
              role: 'assistant',
              text: accText,
              modelId: modelSpec.modelId,
              originEngineType: 'direct',
              originModelId: modelSpec.modelId,
              ...(handoffResult.handoffSummary ? { handoffSummary: handoffResult.handoffSummary } : {}),
              calibratedTsMs: doneCalibratedTs,
              sourceDeviceId: store.snapshot.deviceId
            }
      });
    } else if (!isPromptScopeStale()) {
      store.updateStandaloneSession(session.sessionId, (s) => ({
        ...s,
        messages: s.messages.map((m) =>
          m.id === assistantMsgId && m.streaming
            ? { ...m, streaming: false, completedAt: store.nowFn() }
            : m
        )
      }));
    }
  } catch (err) {
    if (abortController.signal.aborted || isPromptScopeStale()) return;
    const rawDetail = err instanceof Error ? err.message : String(err);
    const errDetail = redactDiagnosticText(rawDetail);
    const code = store.classifyErrorCode(err, 'ERR_NETWORK');
    store.recordLog('provider', 'error', `Direct stream failed (${modelSpec.modelId})`, errDetail);
    store.updateStandaloneSession(session.sessionId, (s) => ({
      ...s,
      messages: s.messages.map((m) =>
        m.id === assistantMsgId ? { ...m, streaming: false, kind: 'error', errorDetail: errDetail } : m
      ),
      updatedAt: store.nowFn()
    }));
    store.raiseUiError(
      code,
      { provider: modelSpec.slotId, modelName: modelSpec.displayName, redactedDetail: errDetail },
      savedTargetKey
    );
  } finally {
    deltaBatcher.cancelAll();
    if (store.activeDirectAbortController === abortController) {
      store.activeDirectAbortController = null;
      if (!isPromptScopeStale()) {
        store.updateSnapshot({ activeDirectStreaming: false }, false);
        if (completedNaturally) store.tryAutoDequeueForTarget(savedTargetKey);
      }
    }
  }
}
