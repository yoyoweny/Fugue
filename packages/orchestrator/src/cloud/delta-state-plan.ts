import type { AgentPlanSnapshot, AgentPlanStep, AnchoredStateCard } from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import { withStateCardLock } from '../session/deterministic-state-card.js';
import {
  ALL_STATE_CARD_SECTIONS,
  isValidRemoteConversationPlanPayload,
  isValidRemoteConversationStatePayload,
  isValidSectionValue,
  loadCloudClearanceMaps,
  parseConversationPlanItemKey,
  parseConversationStateItemKey,
  sanitizePlanForCloudSync,
  sanitizeStateCardForCloudSync,
  type CloudClearanceMaps,
  type StateCardSectionName
} from './delta-state-plan-validation.js';
import { compareLwwTimestamps } from './e2ee-helpers.js';
import type { CloudStateStore } from './state-store.js';
import {
  computePayloadDigest,
  isRecord,
  itemCompositeKey,
  type CloudKnowledgeClearanceReader,
  type CloudStateCardAnchorAccess,
  type LwwVersionStamp
} from './types.js';

export {
  isValidRemoteConversationPlanPayload,
  isValidRemoteConversationStatePayload,
  loadCloudClearanceMaps,
  parseConversationPlanItemKey,
  parseConversationStateItemKey,
  sanitizePlanForCloudSync,
  sanitizeStateCardForCloudSync,
  type CloudClearanceMaps,
  type StateCardSectionName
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

export async function applyRemoteConversationStateItem(
  ctx: {
    orchestrator: LocalWorkspaceOrchestrator;
    anchors?: CloudStateCardAnchorAccess;
    knowledge?: CloudKnowledgeClearanceReader;
    stateStore: CloudStateStore;
  },
  itemKey: string,
  payload: unknown,
  deleted: boolean,
  incomingStamp?: LwwVersionStamp
): Promise<void> {
  if (!ctx.anchors?.saveStateCard) return;
  const generalProj = ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID);
  if (!generalProj) return;
  const parsedKey = parseConversationStateItemKey(itemKey);
  if (!parsedKey) return;
  const { conversationId, section } = parsedKey;
  const existingAgent = ctx.orchestrator.store.getAgent(conversationId);
  if (existingAgent && existingAgent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) {
    return;
  }

  const meta = ctx.stateStore.current;
  const wholeComposite = itemCompositeKey('conversation_state', `card:${conversationId}`);
  const stamp: LwwVersionStamp = incomingStamp ?? {
    calibratedTsMs: ctx.stateStore.calibratedNowMs(),
    deviceId: meta.deviceId
  };

  try {
    await withStateCardLock(GENERAL_WORKSPACE_PROJECT_ID, conversationId, async () => {
      if (deleted && !section) {
        if (ctx.anchors?.deleteStateCard) {
          await ctx.anchors
            .deleteStateCard(GENERAL_WORKSPACE_PROJECT_ID, conversationId)
            .catch(() => undefined);
        }
        meta.itemVersions[wholeComposite] = stamp;
        delete meta.itemDigests[wholeComposite];
        for (const sec of ALL_STATE_CARD_SECTIONS) {
          const secKey = itemCompositeKey('conversation_state', `card:${conversationId}:${sec}`);
          meta.itemVersions[secKey] = stamp;
          delete meta.itemDigests[secKey];
        }
        return;
      }

      const existing =
        (await ctx.anchors
          ?.loadStateCard?.(GENERAL_WORKSPACE_PROJECT_ID, conversationId)
          .catch(() => undefined)) ?? emptyAnchoredStateCard();

      let mergedRaw: AnchoredStateCard = existing;
      if (section) {
        const wholeStamp = meta.itemVersions[wholeComposite];
        if (wholeStamp && compareLwwTimestamps(stamp, wholeStamp) <= 0) {
          return;
        }
        if (deleted) {
          mergedRaw = clearCardSection(existing, section);
        } else if (isRecord(payload)) {
          mergedRaw = applySectionPatchToCard(
            existing,
            section,
            payload.value,
            typeof payload.compactionGeneration === 'number'
              ? payload.compactionGeneration
              : undefined,
            typeof payload.coveredThroughTurn === 'number'
              ? payload.coveredThroughTurn
              : undefined
          );
        }
      } else if (isRecord(payload)) {
        const incomingCard = (
          'card' in payload && isRecord(payload.card) ? payload.card : payload
        ) as Partial<AnchoredStateCard>;
        mergedRaw = {
          ...existing,
          compactionGeneration: Math.max(
            existing.compactionGeneration,
            typeof incomingCard.compactionGeneration === 'number' &&
              Number.isInteger(incomingCard.compactionGeneration) &&
              incomingCard.compactionGeneration >= 0
              ? incomingCard.compactionGeneration
              : 0
          ),
          ...(typeof incomingCard.coveredThroughTurn === 'number' &&
          incomingCard.coveredThroughTurn > (existing.coveredThroughTurn ?? 0)
            ? { coveredThroughTurn: incomingCard.coveredThroughTurn }
            : {}),
          ...(typeof incomingCard.topicCue === 'string'
            ? { topicCue: incomingCard.topicCue }
            : {})
        };
        for (const sec of ALL_STATE_CARD_SECTIONS) {
          const secKey = itemCompositeKey('conversation_state', `card:${conversationId}:${sec}`);
          const secStamp = meta.itemVersions[secKey];
          if (secStamp && compareLwwTimestamps(stamp, secStamp) <= 0) {
            continue;
          }
          const incomingSec = readSectionFromPartialCard(incomingCard, sec);
          if (incomingSec.present && isValidSectionValue(sec, incomingSec.value)) {
            mergedRaw = applySectionPatchToCard(mergedRaw, sec, incomingSec.value);
            meta.itemVersions[secKey] = stamp;
          }
        }
      }

      const clearance = await loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID);
      const normalized = sanitizeStateCardForCloudSync(
        mergedRaw,
        generalProj.workspaceRoot,
        clearance
      );
      await ctx.anchors!.saveStateCard!(GENERAL_WORKSPACE_PROJECT_ID, conversationId, normalized);

      // Keep whole-card digest aligned after ANY whole or section merge so
      // `enqueueLocalStateDiffs` never echo-pushes the merged card back in a loop.
      // Only update `itemVersions[wholeComposite]` for whole-card writes so older
      // whole-cards carrying other missing sections can still merge per-section LWW.
      meta.itemDigests[wholeComposite] = computePayloadDigest({
        conversationId,
        card: normalized
      });
      if (section) {
        const secKey = itemCompositeKey('conversation_state', `card:${conversationId}:${section}`);
        meta.itemVersions[secKey] = stamp;
        meta.itemDigests[secKey] = computePayloadDigest({
          conversationId,
          value: getCardSectionValue(normalized, section)
        });
      } else {
        const prevWholeStamp = meta.itemVersions[wholeComposite];
        if (!prevWholeStamp || compareLwwTimestamps(stamp, prevWholeStamp) > 0) {
          meta.itemVersions[wholeComposite] = stamp;
        }
      }
    });
  } catch (err) {
    console.warn(
      `[cloud-sync] Skipped malformed conversation_state for "${itemKey}":`,
      err instanceof Error ? err.message : String(err)
    );
  }
}

export async function applyRemoteConversationPlanItem(
  ctx: {
    orchestrator: LocalWorkspaceOrchestrator;
    knowledge?: CloudKnowledgeClearanceReader;
    stateStore: CloudStateStore;
  },
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<void> {
  const generalProj = ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID);
  if (!generalProj) return;
  const conversationId = parseConversationPlanItemKey(itemKey);
  if (!conversationId) return;
  const existingAgent = ctx.orchestrator.store.getAgent(conversationId);
  if (!existingAgent || existingAgent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) {
    return;
  }

  try {
    const composite = itemCompositeKey('conversation_plan', `plan:${conversationId}`);
    if (deleted) {
      const cleared: AgentPlanSnapshot = {
        agentId: conversationId,
        steps: [],
        updatedAt: ctx.stateStore.calibratedNowMs()
      };
      ctx.orchestrator.store.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, cleared);
      delete ctx.stateStore.current.itemDigests[composite];
      return;
    }

    if (!isRecord(payload)) return;
    const candidate = 'plan' in payload && isRecord(payload.plan) ? payload.plan : payload;
    if (!Array.isArray(candidate.steps)) return;

    const clearance = await loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID);
    const normalized = sanitizePlanForCloudSync(
      {
        agentId: conversationId,
        ...(typeof candidate.title === 'string' ? { title: candidate.title } : {}),
        ...(typeof candidate.awaitingApproval === 'boolean'
          ? { awaitingApproval: candidate.awaitingApproval }
          : {}),
        steps: candidate.steps as AgentPlanStep[],
        updatedAt:
          typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
            ? candidate.updatedAt
            : ctx.stateStore.calibratedNowMs()
      },
      generalProj.workspaceRoot,
      clearance
    );
    ctx.orchestrator.store.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, normalized);
    ctx.stateStore.current.itemDigests[composite] = computePayloadDigest({
      conversationId,
      plan: normalized
    });
  } catch (err) {
    console.warn(
      `[cloud-sync] Skipped malformed conversation_plan for "${itemKey}":`,
      err instanceof Error ? err.message : String(err)
    );
  }
}
