import type { AgentPlanSnapshot, AgentPlanStep, AnchoredStateCard } from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import { withStateCardLock } from '../session/deterministic-state-card.js';
import {
  extractConversationIdFromItemKey, isValidRemoteConversationPlanPayload, isValidRemoteConversationStatePayload,
  loadCloudClearanceMaps, parseConversationPlanItemKey, parseConversationStateItemKey,
  sanitizePlanForCloudSync, sanitizeStateCardForCloudSync, type CloudClearanceMaps
} from './delta-state-plan-validation.js';
import type { CloudStateStore } from './state-store.js';
import {
  computePayloadDigest, isRecord, type CloudKnowledgeClearanceReader, type CloudStateCardAnchorAccess
} from './types.js';

export {
  extractConversationIdFromItemKey, isValidRemoteConversationPlanPayload, isValidRemoteConversationStatePayload,
  loadCloudClearanceMaps, parseConversationPlanItemKey, parseConversationStateItemKey,
  sanitizePlanForCloudSync, sanitizeStateCardForCloudSync, type CloudClearanceMaps
};

export function canApplyConversationStateRecord(
  orchestrator: LocalWorkspaceOrchestrator,
  anchors: CloudStateCardAnchorAccess | undefined,
  itemKey: string,
  payload: unknown,
  deleted: boolean
): boolean {
  if (!anchors?.saveStateCard) return false;
  if (!orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID)) return false;
  const conversationId = parseConversationStateItemKey(itemKey);
  if (!conversationId) return false;
  if (!isValidRemoteConversationStatePayload(itemKey, payload, deleted)) return false;
  const existingAgent = orchestrator.store.getAgent(conversationId);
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

function isStatePlanAbortError(err: unknown): boolean {
  return err instanceof Error && (
    err.message.includes('CLOUD_CLOSED') ||
    err.message.includes('E2EE_LOCKED') ||
    err.message.includes('CLOUD_AUTH_ABORTED')
  );
}

function normalizeIncomingWholeStateCard(incomingCard: Partial<AnchoredStateCard>): AnchoredStateCard {
  return {
    compactionGeneration:
      typeof incomingCard.compactionGeneration === 'number' &&
      Number.isInteger(incomingCard.compactionGeneration) &&
      incomingCard.compactionGeneration >= 0
        ? incomingCard.compactionGeneration
        : 0,
    ...(typeof incomingCard.coveredThroughTurn === 'number' &&
    Number.isInteger(incomingCard.coveredThroughTurn) &&
    incomingCard.coveredThroughTurn >= 0
      ? { coveredThroughTurn: incomingCard.coveredThroughTurn }
      : {}),
    ...(typeof incomingCard.topicCue === 'string' && incomingCard.topicCue.trim().length > 0
      ? { topicCue: incomingCard.topicCue }
      : {}),
    slot1_goalAndHardConstraintsRef: Array.isArray(incomingCard.slot1_goalAndHardConstraintsRef)
      ? [...incomingCard.slot1_goalAndHardConstraintsRef]
      : [],
    slot2_architecturalConsensus: Array.isArray(incomingCard.slot2_architecturalConsensus)
      ? [...incomingCard.slot2_architecturalConsensus]
      : [],
    slot3_modifiedFilesLedger: Array.isArray(incomingCard.slot3_modifiedFilesLedger)
      ? incomingCard.slot3_modifiedFilesLedger.map((e) => ({
          path: e.path,
          symbolsChanged: e.symbolsChanged ? [...e.symbolsChanged] : [],
          changeSummary: e.changeSummary ?? ''
        }))
      : [],
    slot4_ruledOutHypothesesAndFixes: Array.isArray(incomingCard.slot4_ruledOutHypothesesAndFixes)
      ? incomingCard.slot4_ruledOutHypothesesAndFixes.map((e) => ({
          issue: e.issue,
          failedAttempt: e.failedAttempt ?? '',
          rootCauseOrResolution: e.rootCauseOrResolution ?? ''
        }))
      : [],
    slot5_keyUserDirectivesVerbatim: Array.isArray(incomingCard.slot5_keyUserDirectivesVerbatim)
      ? [...incomingCard.slot5_keyUserDirectivesVerbatim]
      : [],
    slot6_currentActiveFocus:
      typeof incomingCard.slot6_currentActiveFocus === 'string'
        ? incomingCard.slot6_currentActiveFocus
        : '',
    slot7_pendingNextSteps: Array.isArray(incomingCard.slot7_pendingNextSteps)
      ? [...incomingCard.slot7_pendingNextSteps]
      : []
  };
}

/**
 * Whole-card single-granularity LWW handler for `conversation_state` (`card:<convId>`).
 * Winning remote cards cleanly overwrite disk after public-only clearance sanitization;
 * StateCards are deterministically rebuildable from the canonical message ledger.
 */
export async function applyRemoteConversationStateItem(
  ctx: {
    orchestrator: LocalWorkspaceOrchestrator;
    anchors?: CloudStateCardAnchorAccess;
    knowledge?: CloudKnowledgeClearanceReader;
    stateStore: CloudStateStore;
    assertActive?: () => void;
  },
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<{ applied: boolean; digestOverride?: string; retryable?: boolean }> {
  ctx.assertActive?.();
  if (!ctx.anchors?.saveStateCard) return { applied: false };
  const generalProj = ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID);
  if (!generalProj) return { applied: false };
  const conversationId = parseConversationStateItemKey(itemKey);
  if (!conversationId) return { applied: false };
  if (ctx.stateStore.hasDeletedConversationId(conversationId)) return { applied: false };
  const existingAgent = ctx.orchestrator.store.getAgent(conversationId);
  if (existingAgent && existingAgent.projectId !== GENERAL_WORKSPACE_PROJECT_ID) return { applied: false };

  try {
    let applied = false;
    let digestOverride: string | undefined;
    await withStateCardLock(GENERAL_WORKSPACE_PROJECT_ID, conversationId, async () => {
      ctx.assertActive?.();
      if (ctx.stateStore.hasDeletedConversationId(conversationId)) return;
      if (deleted) {
        if (ctx.anchors?.deleteStateCard) {
          await ctx.anchors.deleteStateCard(GENERAL_WORKSPACE_PROJECT_ID, conversationId);
          ctx.assertActive?.();
        }
        applied = true;
        return;
      }
      if (!isRecord(payload)) return;
      const incomingCard = ('card' in payload && isRecord(payload.card) ? payload.card : payload) as Partial<AnchoredStateCard>;
      const rawCard = normalizeIncomingWholeStateCard(incomingCard);
      const clearance = await loadCloudClearanceMaps(ctx.knowledge, GENERAL_WORKSPACE_PROJECT_ID);
      ctx.assertActive?.();
      if (ctx.stateStore.hasDeletedConversationId(conversationId)) return;
      const normalized = sanitizeStateCardForCloudSync(rawCard, generalProj.workspaceRoot, clearance);
      await ctx.anchors!.saveStateCard!(GENERAL_WORKSPACE_PROJECT_ID, conversationId, normalized);
      ctx.assertActive?.();
      digestOverride = computePayloadDigest({ conversationId, card: normalized });
      applied = true;
    });
    return { applied, ...(digestOverride ? { digestOverride } : {}) };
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
  if (ctx.stateStore.hasDeletedConversationId(conversationId)) return { applied: false };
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
    if (ctx.stateStore.hasDeletedConversationId(conversationId)) return { applied: false };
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
