import { MAX_STATE_CARD_UTF8_BYTES, serializeStateCardJson } from '@fugue/client-core';
import type {
  AgentPlanSnapshot,
  AnchoredStateCard,
  GeneralUserPreferences
} from '@fugue/protocol';
import type { StandaloneMobileSession } from '../core/mobile-types';
import { conversationDirPath } from './storage-migration';
import type { MobileStoreInternals } from './types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isSafeSyncSegment(raw: string): boolean {
  const trimmed = raw.trim();
  return (
    trimmed.length > 0 &&
    !trimmed.includes(':') &&
    !trimmed.includes('/') &&
    !trimmed.includes('\\') &&
    !trimmed.includes('..') &&
    !/[\0-\x1f\x7f]/.test(trimmed)
  );
}

/**
 * S1: ONLY whole-card `card:<convId>` is valid. Legacy sectioned keys (`card:<convId>:goal`)
 * return `null` so sync skips them safely without advancing `itemTimestamps` or wedging `cursor`.
 */
export function parseWholeCardItemKey(itemKey: string): string | null {
  if (!itemKey.startsWith('card:')) return null;
  const convId = itemKey.slice('card:'.length);
  return isSafeSyncSegment(convId) ? convId : null;
}

export function parsePlanItemKey(itemKey: string): string | null {
  if (!itemKey.startsWith('plan:')) return null;
  const convId = itemKey.slice('plan:'.length);
  return isSafeSyncSegment(convId) ? convId : null;
}

export function validateRemoteStateCardPayload(
  expectedConvId: string,
  rawPayload: unknown,
  deletedFlag = false
): { deleted: true } | { deleted: false; card: AnchoredStateCard } | null {
  if (deletedFlag) return { deleted: true };
  if (!isRecord(rawPayload)) return null;
  if (
    typeof rawPayload.conversationId === 'string' &&
    rawPayload.conversationId.trim() !== expectedConvId
  ) {
    return null;
  }
  if (rawPayload.deleted === true) return { deleted: true };
  if (!isRecord(rawPayload.card)) return null;
  const rawCard = rawPayload.card as unknown as AnchoredStateCard;
  if (
    !Array.isArray(rawCard.slot1_goalAndHardConstraintsRef) ||
    !Array.isArray(rawCard.slot2_architecturalConsensus) ||
    !Array.isArray(rawCard.slot3_modifiedFilesLedger) ||
    !Array.isArray(rawCard.slot4_ruledOutHypothesesAndFixes) ||
    !Array.isArray(rawCard.slot5_keyUserDirectivesVerbatim) ||
    !Array.isArray(rawCard.slot7_pendingNextSteps)
  ) {
    return null;
  }
  const serialized = serializeStateCardJson(rawCard, {
    maxBytes: MAX_STATE_CARD_UTF8_BYTES
  });
  return { deleted: false, card: serialized.card };
}

export function validateRemotePlanPayload(
  expectedConvId: string,
  rawPayload: unknown,
  deletedFlag = false
): { deleted: true } | { deleted: false; plan: AgentPlanSnapshot } | null {
  if (deletedFlag) return { deleted: true };
  if (!isRecord(rawPayload)) return null;
  if (
    typeof rawPayload.conversationId === 'string' &&
    rawPayload.conversationId.trim() !== expectedConvId
  ) {
    return null;
  }
  if (rawPayload.deleted === true) return { deleted: true };
  if (!isRecord(rawPayload.plan) || !Array.isArray(rawPayload.plan.steps)) return null;
  return { deleted: false, plan: rawPayload.plan as unknown as AgentPlanSnapshot };
}

const GENERAL_PREF_KEYS = new Set<string>([
  'customInstructions',
  'defaultExpandThinking',
  'desktopNotifications',
  'swarmMaxWorkers',
  'updateChannel',
  'anonymousDiagnosticsEnabled',
  'autoProbeLocalAcpOnBoot',
  'shareCrossEngineMemory',
  'allowPeerAgentCollaboration'
]);

function isValidGeneralPrefField(key: string, value: unknown): boolean {
  switch (key) {
    case 'customInstructions':
      return typeof value === 'string';
    case 'defaultExpandThinking':
    case 'desktopNotifications':
    case 'anonymousDiagnosticsEnabled':
    case 'autoProbeLocalAcpOnBoot':
    case 'shareCrossEngineMemory':
    case 'allowPeerAgentCollaboration':
      return typeof value === 'boolean';
    case 'swarmMaxWorkers':
      return typeof value === 'number' && Number.isInteger(value) && value >= 3 && value <= 8;
    case 'updateChannel':
      return value === 'stable' || value === 'beta';
    default:
      return false;
  }
}

export function extractValidGeneralPreferences(
  rawPayload: unknown
): Partial<GeneralUserPreferences> | null {
  if (!isRecord(rawPayload)) return null;
  const candidate =
    'generalPreferences' in rawPayload && isRecord(rawPayload.generalPreferences)
      ? rawPayload.generalPreferences
      : rawPayload;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(candidate)) {
    if (GENERAL_PREF_KEYS.has(k) && isValidGeneralPrefField(k, v)) {
      out[k] = v;
    }
  }
  return Object.keys(out).length > 0 ? (out as Partial<GeneralUserPreferences>) : null;
}

export function buildDeterministicMobileStateCard(
  session: StandaloneMobileSession,
  _nowMs: number
): AnchoredStateCard {
  const prev = session.stateCard;
  const userMsgs = session.messages.filter((m) => m.role === 'user' && m.text.trim().length > 0);
  const firstUser = userMsgs[0]?.text.trim().slice(0, 240);
  const latestUser = userMsgs[userMsgs.length - 1]?.text.trim().slice(0, 240);
  const slot1 =
    prev?.slot1_goalAndHardConstraintsRef && prev.slot1_goalAndHardConstraintsRef.length > 0
      ? prev.slot1_goalAndHardConstraintsRef
      : firstUser
        ? [firstUser]
        : [];
  const rawCard: AnchoredStateCard = {
    compactionGeneration: (prev?.compactionGeneration ?? 0) + 1,
    slot1_goalAndHardConstraintsRef: slot1,
    slot2_architecturalConsensus: prev?.slot2_architecturalConsensus ?? [],
    slot3_modifiedFilesLedger: prev?.slot3_modifiedFilesLedger ?? [],
    slot4_ruledOutHypothesesAndFixes: prev?.slot4_ruledOutHypothesesAndFixes ?? [],
    slot5_keyUserDirectivesVerbatim: prev?.slot5_keyUserDirectivesVerbatim ?? [],
    slot6_currentActiveFocus: latestUser || prev?.slot6_currentActiveFocus || session.title,
    slot7_pendingNextSteps: prev?.slot7_pendingNextSteps ?? [],
    coveredThroughTurn: session.messages.filter((m) => m.role !== 'system').length,
    topicCue: (session.title || latestUser || 'Mobile conversation').slice(0, 120)
  };
  return serializeStateCardJson(rawCard, { maxBytes: MAX_STATE_CARD_UTF8_BYTES }).card;
}

export function markConversationDeletedPermanently(
  store: MobileStoreInternals,
  conversationId: string,
  options?: { keepDeleteEvent?: boolean }
): string[] {
  store.deletedConversationIds.add(conversationId);
  store.dirtyConversationIds.delete(conversationId);

  store.outboxItems.delete(`conversation_state:card:${conversationId}`);
  store.outboxItems.delete(`conversation_plan:plan:${conversationId}`);
  if (!options?.keepDeleteEvent) {
    store.outboxItems.delete(`conversation_meta:${conversationId}`);
  }

  for (let i = store.outboxEvents.length - 1; i >= 0; i -= 1) {
    const ev = store.outboxEvents[i];
    if (ev?.conversationId !== conversationId) continue;
    if (options?.keepDeleteEvent && ev.eventType === 'conversation.deleted') continue;
    store.outboxEvents.splice(i, 1);
  }

  const runDelete = () =>
    store.documentStore.deletePath(conversationDirPath(conversationId)).catch(() => undefined);
  store.persistChain = store.persistChain.then(runDelete, runDelete);
  return Array.from(store.deletedConversationIds);
}
