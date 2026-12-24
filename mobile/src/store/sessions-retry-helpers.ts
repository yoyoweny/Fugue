import { redactDiagnosticText } from '../core/mobile-helpers';
import {
  type MobileChatMessage,
  type MobileMessageResponseVersion
} from '../core/mobile-types';
import { BUILTIN_DIRECT_MODELS } from '../core/direct';
import { generateShortId } from './selectors';
import { serializeMobileMessageForSync } from './sync-message-mapper';
import type { MobileStoreInternals } from './types';

/** Restores prior assistant response version cleanly if an in-place retry is aborted empty. */
export function restorePreviousVersionOnAbort(
  store: MobileStoreInternals,
  sessionId: string,
  assistantMsgId: string,
  baseVersions: MobileMessageResponseVersion[],
  wallEnd: number
): void {
  const orig = baseVersions[baseVersions.length - 1] ?? baseVersions[0];
  if (!orig) return;
  const restoredIdx = baseVersions.length - 1;
  store.updateStandaloneSession(sessionId, (cur) => ({
    ...cur,
    messages: cur.messages.map((m) =>
      m.id === assistantMsgId
        ? {
            ...m,
            text: orig.text,
            thinking: orig.thinking,
            originEngineType: orig.originEngineType,
            originModelId: orig.originModelId,
            modelId: orig.modelId,
            durationMs: orig.durationMs,
            usage: orig.usage,
            streaming: false,
            kind: undefined,
            errorDetail: undefined,
            retryStatusNotice: 'cancelled',
            responseVersions: baseVersions,
            activeVersionIndex: restoredIdx
          }
        : m
    ),
    updatedAt: wallEnd
  }));
}

/** Enqueues E2EE outbox updates for a completed in-place assistant retry turn. */
export function enqueueSyncedRetryVersion(
  store: MobileStoreInternals,
  sessionId: string,
  updatedAssistant: MobileChatMessage | undefined,
  wallEnd: number
): void {
  const latestSess = store.snapshot.standaloneSessions.find((s) => s.sessionId === sessionId);
  if (!latestSess || !updatedAssistant) return;
  store.recordLocalLwwAndEnqueue({
    itemKind: 'conversation_meta',
    itemKey: sessionId,
    payload: store.buildConversationMetaPayload(latestSess, wallEnd),
    calibratedTsMs: wallEnd
  });
  store.enqueueConversationEvent({
    eventId: generateShortId('retryv'),
    conversationId: sessionId,
    eventType: 'message.assistant_result',
    calibratedTsMs: wallEnd,
    payload: serializeMobileMessageForSync({
      msg: updatedAssistant,
      conversationId: sessionId,
      deviceId: store.snapshot.deviceId,
      originEngineTypeFallback: 'direct'
    })
  });
}

/** Records a failed response version entry on an in-place direct retry turn. */
export function recordFailedDirectRetry(
  store: MobileStoreInternals,
  sessionId: string,
  assistantMsgId: string,
  baseVersions: MobileMessageResponseVersion[],
  modelSpec: (typeof BUILTIN_DIRECT_MODELS)[number],
  err: unknown
): void {
  const wallErr = store.nowFn();
  const detail = redactDiagnosticText(err instanceof Error ? err.message : String(err));
  const failedVersion: MobileMessageResponseVersion = {
    id: generateShortId('ver'),
    text: '',
    originEngineType: 'direct',
    originModelId: modelSpec.modelId,
    modelId: modelSpec.modelId,
    engineLabel: modelSpec.displayName,
    createdAt: wallErr,
    failedDetail: detail
  };
  const nextVersions = [...baseVersions, failedVersion];
  store.updateStandaloneSession(sessionId, (cur) => ({
    ...cur,
    messages: cur.messages.map((m) =>
      m.id === assistantMsgId
        ? {
            ...m,
            text: '',
            streaming: false,
            kind: 'error',
            errorDetail: detail,
            retryStatusNotice: undefined,
            responseVersions: nextVersions,
            activeVersionIndex: nextVersions.length - 1
          }
        : m
    ),
    updatedAt: wallErr
  }));
}
