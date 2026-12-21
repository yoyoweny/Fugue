import type { AgentPlanSnapshot, AgentPlanStep, AnchoredStateCard } from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import { withStateCardLock } from '../session/deterministic-state-card.js';
import {
  ALL_STATE_CARD_SECTIONS, isValidRemoteConversationPlanPayload, isValidRemoteConversationStatePayload,
  isValidSectionValue, loadCloudClearanceMaps, parseConversationPlanItemKey, parseConversationStateItemKey,
  sanitizePlanForCloudSync, sanitizeStateCardForCloudSync, type CloudClearanceMaps, type StateCardSectionName
} from './delta-state-plan-validation.js';
import { compareLwwTimestamps } from './e2ee-helpers.js';
import type { CloudStateStore } from './state-store.js';
import {
  computePayloadDigest, isRecord, itemCompositeKey, type CloudKnowledgeClearanceReader,
  type CloudStateCardAnchorAccess, type LwwVersionStamp, type PendingOutboxItemEntry
} from './types.js';

export {
  isValidRemoteConversationPlanPayload, isValidRemoteConversationStatePayload, loadCloudClearanceMaps,
  parseConversationPlanItemKey, parseConversationStateItemKey, sanitizePlanForCloudSync,
  sanitizeStateCardForCloudSync, type CloudClearanceMaps, type StateCardSectionName
};

function emptyAnchoredStateCard(): AnchoredStateCard {
  return {
    compactionGeneration: 0,
    slot1_goalAndHardConstraintsRef: [],
    slot2_architecturalConsensus: [],
    slot3_modifiedFilesLedger: [],
    slot4_ruledOutHypothesesAndFixes: [],
    slot5_keyUserDirectivesVerbatim: [],
    slot6_currentActiveFocus: '',
    slot7_pendingNextSteps: []
  };
}

const SECTION_TO_FIELD: Readonly<Record<StateCardSectionName, keyof AnchoredStateCard>> = {
  goal: 'slot1_goalAndHardConstraintsRef',
  consensus: 'slot2_architecturalConsensus',
  files: 'slot3_modifiedFilesLedger',
  ruled_out: 'slot4_ruledOutHypothesesAndFixes',
  directives: 'slot5_keyUserDirectivesVerbatim',
  focus: 'slot6_currentActiveFocus',
  next_steps: 'slot7_pendingNextSteps'
};

function getCardSectionValue(card: AnchoredStateCard, section: StateCardSectionName): unknown {
  return card[SECTION_TO_FIELD[section]];
}

function clearCardSection(card: AnchoredStateCard, section: StateCardSectionName): AnchoredStateCard {
  const field = SECTION_TO_FIELD[section];
  return { ...card, [field]: section === 'focus' ? '' : [] };
}

function applySectionPatchToCard(
  base: AnchoredStateCard,
  section: StateCardSectionName,
  value: unknown,
  compactionGeneration?: number,
  coveredThroughTurn?: number
): AnchoredStateCard {
  const next: AnchoredStateCard = {
    ...base,
    ...(typeof compactionGeneration === 'number' && compactionGeneration > base.compactionGeneration
      ? { compactionGeneration: Math.floor(compactionGeneration) }
      : {}),
    ...(typeof coveredThroughTurn === 'number' && coveredThroughTurn > (base.coveredThroughTurn ?? 0)
      ? { coveredThroughTurn: Math.floor(coveredThroughTurn) }
      : {})
  };
  if (!isValidSectionValue(section, value)) return next;
  if (section === 'files') {
    next.slot3_modifiedFilesLedger = (
      value as Array<{ path: string; symbolsChanged?: string[]; changeSummary?: string }>
    ).map((e) => ({ path: e.path, symbolsChanged: e.symbolsChanged ? [...e.symbolsChanged] : [], changeSummary: e.changeSummary ?? '' }));
  } else if (section === 'ruled_out') {
    next.slot4_ruledOutHypothesesAndFixes = (
      value as Array<{ issue: string; failedAttempt?: string; rootCauseOrResolution?: string }>
    ).map((e) => ({ issue: e.issue, failedAttempt: e.failedAttempt ?? '', rootCauseOrResolution: e.rootCauseOrResolution ?? '' }));
  } else if (section === 'focus') {
    next.slot6_currentActiveFocus = value as string;
  } else {
    (next as unknown as Record<string, unknown>)[SECTION_TO_FIELD[section]] = [...(value as string[])];
  }
  return next;
}

function readSectionFromPartialCard(
  incoming: Partial<AnchoredStateCard>,
  section: StateCardSectionName
): { present: boolean; value: unknown } {
  const field = SECTION_TO_FIELD[section];
  return { present: field in incoming, value: incoming[field] };
}

export function canApplyConversationStateRecord(
  orchestrator: LocalWorkspaceOrchestrator,
  anchors: CloudStateCardAnchorAccess | undefined,
  itemKey: string,
  payload: unknown,
  deleted: boolean
): boolean {
  if (!anchors?.saveStateCard) return false;
  if (!orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)) return false;
  const parsed = parseConversationStateItemKey(itemKey);
  if (!parsed) return false;
  if (!isValidRemoteConversationStatePayload(itemKey, payload, deleted)) return false;
  const existingAgent = orchestrator.store.getAgent(parsed.conversationId);
  if (existingAgent && existingAgent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) {
    return false;
  }
  return true;
}

export function canApplyConversationPlanRecord(
  orchestrator: LocalWorkspaceOrchestrator,
  itemKey: string,
  payload: unknown,
  deleted: boolean
): boolean {
  if (!orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)) return false;
  const conversationId = parseConversationPlanItemKey(itemKey);
  if (!conversationId) return false;
  if (!isValidRemoteConversationPlanPayload(itemKey, payload, deleted)) return false;
  const existingAgent = orchestrator.store.getAgent(conversationId);
  return Boolean(existingAgent && existingAgent.projectId === GENERAL_WORKSPACE_PROJECT_ID);
}

function isNotNewerThanPendingOrMeta(
  stamp: LwwVersionStamp,
  metaStamp: LwwVersionStamp | undefined,
  pending: PendingOutboxItemEntry | undefined
): boolean {
  if (metaStamp && compareLwwTimestamps(stamp, metaStamp) <= 0) return true;
  return Boolean(pending && compareLwwTimestamps(stamp, { calibratedTsMs: pending.calibratedTsMs, deviceId: pending.deviceId }) <= 0);
}

export function shouldAcceptConversationStateTimestamp(
  stateStore: CloudStateStore,
  itemKey: string,
  incomingStamp: LwwVersionStamp,
  pendingItemOutbox?: ReadonlyMap<string, PendingOutboxItemEntry>
): boolean {
  const parsed = parseConversationStateItemKey(itemKey);
  if (!parsed) return false;
  const meta = stateStore.current;
  const wholeKey = itemCompositeKey('conversation_state', `card:${parsed.conversationId}`);
  if (isNotNewerThanPendingOrMeta(incomingStamp, meta.itemVersions[wholeKey], pendingItemOutbox?.get(wholeKey))) return false;
  if (parsed.section) {
    const secKey = itemCompositeKey('conversation_state', `card:${parsed.conversationId}:${parsed.section}`);
    if (isNotNewerThanPendingOrMeta(incomingStamp, meta.itemVersions[secKey], pendingItemOutbox?.get(secKey))) return false;
  }
  return true;
}

function isStatePlanAbortError(err: unknown): boolean {
  return err instanceof Error && (err.message.includes('CLOUD_CLOSED') || err.message.includes('E2EE_LOCKED') || err.message.includes('CLOUD_AUTH_ABORTED'));
}

export async function applyRemoteConversationStateItem(
  ctx: {
    orchestrator: LocalWorkspaceOrchestrator;
    anchors?: CloudStateCardAnchorAccess;
    knowledge?: CloudKnowledgeClearanceReader;
    stateStore: CloudStateStore;
    pendingItemOutbox?: ReadonlyMap<string, PendingOutboxItemEntry>;
    assertActive?: () => void;
  },
  itemKey: string,
  payload: unknown,
  deleted: boolean,
  incomingStamp?: LwwVersionStamp
): Promise<{ applied: boolean; retryable?: boolean }> {
  ctx.assertActive?.();
  if (!ctx.anchors?.saveStateCard) return { applied: false };
  const generalProj = ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID);
  if (!generalProj) return { applied: false };
  const parsedKey = parseConversationStateItemKey(itemKey);
  if (!parsedKey) return { applied: false };
  const { conversationId, section } = parsedKey;
  const existingAgent = ctx.orchestrator.store.getAgent(conversationId);
  if (existingAgent && existingAgent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) return { applied: false };

  const wholeComposite = itemCompositeKey('conversation_state', `card:${conversationId}`);
  const stamp: LwwVersionStamp = incomingStamp ?? { calibratedTsMs: ctx.stateStore.calibratedNowMs(), deviceId: ctx.stateStore.getDeviceId() };

  try {
    let applied = false;
    await withStateCardLock(GENERAL_WORKSPACE_PROJECT_ID, conversationId, async () => {
      ctx.assertActive?.();
      if (deleted && !section) {
        const existing = await ctx.anchors?.loadStateCard?.(GENERAL_WORKSPACE_PROJECT_ID, conversationId).catch(() => undefined);
        ctx.assertActive?.();
        const curMeta = ctx.stateStore.current;
        const prevWholeAckDigest = Object.hasOwn(curMeta.itemDigests, wholeComposite) ? curMeta.itemDigests[wholeComposite] : undefined;
        let merged = existing ?? emptyAnchoredStateCard();
        let keptNewerSection = false;
        const clearedSections: StateCardSectionName[] = [];
        for (const sec of ALL_STATE_CARD_SECTIONS) {
          const secKey = itemCompositeKey('conversation_state', `card:${conversationId}:${sec}`);
          if (isNotNewerThanPendingOrMeta(stamp, curMeta.itemVersions[secKey], ctx.pendingItemOutbox?.get(secKey))) {
            keptNewerSection = true; continue;
          }
          merged = clearCardSection(merged, sec);
          if (sec === 'focus') delete merged.topicCue;
          clearedSections.push(sec);
        }
        let persistedNormalized: AnchoredStateCard | undefined;
        let existingMatchedAck = false;
        if (keptNewerSection && existing) {
          const clearance = await loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID);
          ctx.assertActive?.();
          const preMergeSanitized = sanitizeStateCardForCloudSync(existing, generalProj.workspaceRoot, clearance);
          existingMatchedAck =
            prevWholeAckDigest !== undefined &&
            computePayloadDigest({ conversationId, card: preMergeSanitized }) === prevWholeAckDigest;
          persistedNormalized = sanitizeStateCardForCloudSync(merged, generalProj.workspaceRoot, clearance);
          await ctx.anchors!.saveStateCard!(GENERAL_WORKSPACE_PROJECT_ID, conversationId, persistedNormalized);
          ctx.assertActive?.();
        } else if (ctx.anchors?.deleteStateCard) {
          await ctx.anchors.deleteStateCard(GENERAL_WORKSPACE_PROJECT_ID, conversationId);
          ctx.assertActive?.();
        }
        const postMeta = ctx.stateStore.current;
        for (const sec of clearedSections) {
          const secKey = itemCompositeKey('conversation_state', `card:${conversationId}:${sec}`);
          const prevSec = postMeta.itemVersions[secKey];
          if (!prevSec || compareLwwTimestamps(stamp, prevSec) > 0) { postMeta.itemVersions[secKey] = stamp; delete postMeta.itemDigests[secKey]; }
        }
        const prevWhole = postMeta.itemVersions[wholeComposite];
        if (!prevWhole || compareLwwTimestamps(stamp, prevWhole) > 0) {
          postMeta.itemVersions[wholeComposite] = stamp;
          if (persistedNormalized && existingMatchedAck && !ctx.pendingItemOutbox?.has(wholeComposite)) {
            postMeta.itemDigests[wholeComposite] = computePayloadDigest({ conversationId, card: persistedNormalized });
          } else {
            delete postMeta.itemDigests[wholeComposite];
          }
        }
        applied = true;
        return;
      }

      const loadedExisting = await ctx.anchors?.loadStateCard?.(GENERAL_WORKSPACE_PROJECT_ID, conversationId).catch(() => undefined);
      const existing = loadedExisting ?? emptyAnchoredStateCard();
      ctx.assertActive?.();

      const mergeMeta = ctx.stateStore.current;
      const prevWholeAckDigest = Object.hasOwn(mergeMeta.itemDigests, wholeComposite) ? mergeMeta.itemDigests[wholeComposite] : undefined;
      let mergedRaw: AnchoredStateCard = existing;
      const updatedWholeSections: StateCardSectionName[] = [];
      if (section) {
        if (!shouldAcceptConversationStateTimestamp(ctx.stateStore, itemKey, stamp, ctx.pendingItemOutbox)) return;
        if (deleted) {
          mergedRaw = clearCardSection(existing, section);
          if (section === 'focus') delete mergedRaw.topicCue;
        } else if (isRecord(payload)) {
          mergedRaw = applySectionPatchToCard(
            existing, section, payload.value,
            typeof payload.compactionGeneration === 'number' ? payload.compactionGeneration : undefined,
            typeof payload.coveredThroughTurn === 'number' ? payload.coveredThroughTurn : undefined
          );
        }
      } else if (isRecord(payload)) {
        const incomingCard = ('card' in payload && isRecord(payload.card) ? payload.card : payload) as Partial<AnchoredStateCard>;
        const focusSecKey = itemCompositeKey('conversation_state', `card:${conversationId}:focus`);
        const canUpdateTopicCue = !isNotNewerThanPendingOrMeta(stamp, mergeMeta.itemVersions[focusSecKey], ctx.pendingItemOutbox?.get(focusSecKey));
        mergedRaw = {
          ...existing,
          compactionGeneration: Math.max(
            existing.compactionGeneration,
            typeof incomingCard.compactionGeneration === 'number' && Number.isInteger(incomingCard.compactionGeneration) && incomingCard.compactionGeneration >= 0
              ? incomingCard.compactionGeneration : 0
          ),
          ...(typeof incomingCard.coveredThroughTurn === 'number' && incomingCard.coveredThroughTurn > (existing.coveredThroughTurn ?? 0)
            ? { coveredThroughTurn: incomingCard.coveredThroughTurn } : {})
        };
        if (canUpdateTopicCue) {
          if (typeof incomingCard.topicCue === 'string' && incomingCard.topicCue.trim().length > 0) mergedRaw.topicCue = incomingCard.topicCue;
          else delete mergedRaw.topicCue;
        }
        for (const sec of ALL_STATE_CARD_SECTIONS) {
          const secKey = itemCompositeKey('conversation_state', `card:${conversationId}:${sec}`);
          if (isNotNewerThanPendingOrMeta(stamp, mergeMeta.itemVersions[secKey], ctx.pendingItemOutbox?.get(secKey))) continue;
          const incomingSec = readSectionFromPartialCard(incomingCard, sec);
          if (incomingSec.present && isValidSectionValue(sec, incomingSec.value)) {
            mergedRaw = applySectionPatchToCard(mergedRaw, sec, incomingSec.value);
            updatedWholeSections.push(sec);
          }
        }
      }

      const clearance = await loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID);
      ctx.assertActive?.();
      const preMergeSanitized = loadedExisting
        ? sanitizeStateCardForCloudSync(loadedExisting, generalProj.workspaceRoot, clearance)
        : undefined;
      const existingMatchedAck =
        prevWholeAckDigest !== undefined &&
        preMergeSanitized !== undefined &&
        computePayloadDigest({ conversationId, card: preMergeSanitized }) === prevWholeAckDigest;
      const normalized = sanitizeStateCardForCloudSync(mergedRaw, generalProj.workspaceRoot, clearance);
      await ctx.anchors!.saveStateCard!(GENERAL_WORKSPACE_PROJECT_ID, conversationId, normalized);
      ctx.assertActive?.();

      const postMeta = ctx.stateStore.current;
      if (section) {
        const secKey = itemCompositeKey('conversation_state', `card:${conversationId}:${section}`);
        const prevSec = postMeta.itemVersions[secKey];
        if (!prevSec || compareLwwTimestamps(stamp, prevSec) > 0) {
          postMeta.itemVersions[secKey] = stamp;
          if (deleted) delete postMeta.itemDigests[secKey];
          else postMeta.itemDigests[secKey] = computePayloadDigest({ conversationId, value: getCardSectionValue(normalized, section) });
          if (existingMatchedAck && !ctx.pendingItemOutbox?.has(wholeComposite)) {
            postMeta.itemDigests[wholeComposite] = computePayloadDigest({ conversationId, card: normalized });
          } else {
            delete postMeta.itemDigests[wholeComposite];
          }
        }
      } else {
        for (const sec of updatedWholeSections) {
          const secKey = itemCompositeKey('conversation_state', `card:${conversationId}:${sec}`);
          const prevSec = postMeta.itemVersions[secKey];
          if (!prevSec || compareLwwTimestamps(stamp, prevSec) > 0) postMeta.itemVersions[secKey] = stamp;
        }
        const prevWholeStamp = postMeta.itemVersions[wholeComposite];
        if (!prevWholeStamp || compareLwwTimestamps(stamp, prevWholeStamp) > 0) {
          postMeta.itemVersions[wholeComposite] = stamp;
          const overwroteAllSections = updatedWholeSections.length === ALL_STATE_CARD_SECTIONS.length;
          if (overwroteAllSections || (existingMatchedAck && !ctx.pendingItemOutbox?.has(wholeComposite))) {
            postMeta.itemDigests[wholeComposite] = computePayloadDigest({ conversationId, card: normalized });
          } else {
            delete postMeta.itemDigests[wholeComposite];
          }
        }
      }
      applied = true;
    });
    return { applied };
  } catch (err) {
    if (isStatePlanAbortError(err)) throw err;
    console.warn(`[cloud-sync] Failed persisting conversation_state for "${itemKey}":`, err instanceof Error ? err.message : String(err));
    return { applied: false, retryable: true };
  }
}

export async function applyRemoteConversationPlanItem(
  ctx: {
    orchestrator: LocalWorkspaceOrchestrator;
    knowledge?: CloudKnowledgeClearanceReader;
    stateStore: CloudStateStore;
    assertActive?: () => void;
  },
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<{ applied: boolean; digestOverride?: string; retryable?: boolean }> {
  ctx.assertActive?.();
  const generalProj = ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID);
  if (!generalProj) return { applied: false };
  const conversationId = parseConversationPlanItemKey(itemKey);
  if (!conversationId) return { applied: false };
  const existingAgent = ctx.orchestrator.store.getAgent(conversationId);
  if (!existingAgent || existingAgent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) return { applied: false };

  try {
    if (deleted) {
      ctx.orchestrator.store.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, {
        agentId: conversationId, steps: [], updatedAt: ctx.stateStore.calibratedNowMs()
      });
      return { applied: true };
    }

    if (!isRecord(payload)) return { applied: false };
    const candidate = 'plan' in payload && isRecord(payload.plan) ? payload.plan : payload;
    if (!Array.isArray(candidate.steps)) return { applied: false };

    const clearance = await loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID);
    ctx.assertActive?.();
    const normalized = sanitizePlanForCloudSync(
      {
        agentId: conversationId,
        ...(typeof candidate.title === 'string' ? { title: candidate.title } : {}),
        ...(typeof candidate.awaitingApproval === 'boolean' ? { awaitingApproval: candidate.awaitingApproval } : {}),
        steps: candidate.steps as AgentPlanStep[],
        updatedAt:
          typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
            ? candidate.updatedAt : ctx.stateStore.calibratedNowMs()
      },
      generalProj.workspaceRoot,
      clearance
    );
    ctx.orchestrator.store.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, normalized);
    return { applied: true, digestOverride: computePayloadDigest({ conversationId, plan: normalized }) };
  } catch (err) {
    if (isStatePlanAbortError(err)) throw err;
    console.warn(`[cloud-sync] Failed persisting conversation_plan for "${itemKey}":`, err instanceof Error ? err.message : String(err));
    return { applied: false, retryable: true };
  }
}
