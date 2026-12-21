import {
  buildFullProjectionHandoff,
  buildPersistedHandoffSummary
} from '@fugue/client-core';
import type {
  AgentEngineType,
  CanonicalMessage,
  CrossEngineContextHandoff,
  MessageOriginEngineType,
  PersistedHandoffSummary
} from '@fugue/protocol';
import type { MobileChatMessage, StandaloneMobileSession } from '../core/mobile-types';

export function mobileMessagesToCanonicalMessages(
  messages: readonly MobileChatMessage[],
  sessionDefaultEngine?: MessageOriginEngineType
): CanonicalMessage[] {
  return messages
    .filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'system')
    .filter((m) => !m.streaming)
    .map((m, idx) => {
      const blocks: CanonicalMessage['blocks'] = [];
      if (m.attachments) {
        for (const img of m.attachments) {
          blocks.push({
            type: 'image',
            mimeType: img.mimeType,
            dataBase64: img.dataBase64,
            ...(img.fileName ? { fileName: img.fileName } : {})
          });
        }
      }
      if (m.text) {
        blocks.push({ type: 'text', text: m.text });
      }
      const originEngine = m.originEngineType ?? sessionDefaultEngine;
      const originModel = m.originModelId ?? m.modelId;
      return {
        id: m.id,
        role: m.role,
        turnIndex: m.turn ?? idx + 1,
        blocks,
        createdAt: m.calibratedTsMs ?? m.createdAt,
        ...(originEngine ? { originEngineType: originEngine } : {}),
        ...(originModel ? { originModelId: originModel } : {}),
        ...(m.handoffSummary ? { handoffSummary: m.handoffSummary } : {})
      };
    });
}

export interface PocketDirectHandoffResult {
  crossEngineSwitch: boolean;
  fromEngine?: MessageOriginEngineType;
  fromModelId?: string;
  handoff?: CrossEngineContextHandoff;
  handoffSummary?: PersistedHandoffSummary;
  injectedContextMarkdown?: string;
}

export function preparePocketDirectHandoff(params: {
  session: StandaloneMobileSession;
  shareCrossEngineMemory: boolean;
  maxRecentTurns?: number;
}): PocketDirectHandoffResult {
  const { session, shareCrossEngineMemory, maxRecentTurns = 8 } = params;
  const completedMsgs = session.messages.filter((m) => !m.streaming && m.role !== 'system');
  const lastAssistant = [...completedMsgs].reverse().find((m) => m.role === 'assistant');

  const fromEngine: MessageOriginEngineType | undefined =
    lastAssistant?.originEngineType ??
    session.engineType ??
    (session.boundHostId ? 'native' : undefined);
  const fromModelId = lastAssistant?.originModelId ?? lastAssistant?.modelId ?? session.modelId;
  const crossEngineSwitch = Boolean(fromEngine && fromEngine !== 'direct' && completedMsgs.length > 0);

  if (!shareCrossEngineMemory) {
    return { crossEngineSwitch, fromEngine, fromModelId };
  }

  if (!crossEngineSwitch && !session.stateCard) {
    return { crossEngineSwitch: false, fromEngine, fromModelId };
  }

  const canonical = mobileMessagesToCanonicalMessages(completedMsgs, session.engineType);
  if (canonical.length === 0 && !session.stateCard) {
    return { crossEngineSwitch: false, fromEngine, fromModelId };
  }

  const handoff = buildFullProjectionHandoff({
    messages: canonical,
    targetEngine: 'native',
    ...(fromEngine && fromEngine !== 'direct'
      ? { fromEngine: fromEngine as AgentEngineType }
      : {}),
    ...(session.stateCard ? { stateCard: session.stateCard } : {}),
    maxRecentTurns
  });

  const handoffSummary = crossEngineSwitch
    ? buildPersistedHandoffSummary(handoff, fromModelId)
    : undefined;

  return {
    crossEngineSwitch,
    fromEngine,
    fromModelId,
    handoff,
    ...(handoffSummary ? { handoffSummary } : {}),
    ...(handoff.summaryMarkdown.trim() ? { injectedContextMarkdown: handoff.summaryMarkdown } : {})
  };
}
