import {
  MAX_STATE_CARD_UTF8_BYTES,
  scrubPersonalPathsInText,
  serializeStateCardJson
} from '@fugue/client-core';
import type {
  AgentPlanSnapshot,
  AgentPlanStep,
  AnchoredStateCard,
  PlanStepStatus
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import type { CloudStateStore } from './state-store.js';
import {
  computePayloadDigest,
  isRecord,
  itemCompositeKey,
  type CloudStateCardAnchorAccess
} from './types.js';

export type StateCardSectionName =
  | 'goal'
  | 'consensus'
  | 'files'
  | 'ruled_out'
  | 'directives'
  | 'focus'
  | 'next_steps';

const VALID_CARD_SECTIONS = new Set<string>([
  'goal',
  'consensus',
  'files',
  'ruled_out',
  'directives',
  'focus',
  'next_steps'
]);

const VALID_PLAN_STATUSES = new Set<PlanStepStatus>([
  'pending',
  'in_progress',
  'completed',
  'skipped'
]);

export interface ParsedConversationStateKey {
  conversationId: string;
  section?: StateCardSectionName;
}

export function parseConversationStateItemKey(itemKey: string): ParsedConversationStateKey | null {
  const trimmed = itemKey.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('card:')) {
    const rest = trimmed.slice('card:'.length);
    const lastColon = rest.lastIndexOf(':');
    if (lastColon > 0) {
      const maybeSection = rest.slice(lastColon + 1);
      if (VALID_CARD_SECTIONS.has(maybeSection)) {
        const convId = rest.slice(0, lastColon).trim();
        return convId
          ? { conversationId: convId, section: maybeSection as StateCardSectionName }
          : null;
      }
    }
    return rest.trim() ? { conversationId: rest.trim() } : null;
  }
  return { conversationId: trimmed };
}

export function parseConversationPlanItemKey(itemKey: string): string | null {
  const trimmed = itemKey.trim();
  if (!trimmed) return null;
  const raw = trimmed.startsWith('plan:') ? trimmed.slice('plan:'.length).trim() : trimmed;
  return raw || null;
}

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

function isWholeStateCardLike(raw: unknown): raw is AnchoredStateCard {
  if (!isRecord(raw)) return false;
  return (
    Array.isArray(raw.slot1_goalAndHardConstraintsRef) ||
    Array.isArray(raw.slot2_architecturalConsensus) ||
    Array.isArray(raw.slot3_modifiedFilesLedger) ||
    Array.isArray(raw.slot4_ruledOutHypothesesAndFixes) ||
    Array.isArray(raw.slot5_keyUserDirectivesVerbatim) ||
    typeof raw.slot6_currentActiveFocus === 'string' ||
    Array.isArray(raw.slot7_pendingNextSteps)
  );
}

/**
 * Validates incoming `conversation_state` LWW payload BEFORE LWW metadata mutation so malformed
 * or stub payloads never poison `itemVersions` / `itemDigests`.
 */
export function isValidRemoteConversationStatePayload(
  itemKey: string,
  payload: unknown,
  deleted: boolean
): boolean {
  const parsedKey = parseConversationStateItemKey(itemKey);
  if (!parsedKey) return false;
  if (deleted) return true;
  if (!isRecord(payload)) return false;
  if (parsedKey.section) {
    return 'value' in payload;
  }
  const candidate = isRecord(payload.card) ? payload.card : payload;
  return isWholeStateCardLike(candidate);
}

/**
 * Validates incoming `conversation_plan` LWW payload BEFORE LWW metadata mutation.
 */
export function isValidRemoteConversationPlanPayload(
  itemKey: string,
  payload: unknown,
  deleted: boolean
): boolean {
  if (!parseConversationPlanItemKey(itemKey)) return false;
  if (deleted) return true;
  if (!isRecord(payload)) return false;
  const candidate = isRecord(payload.plan) ? payload.plan : payload;
  return isRecord(candidate) && Array.isArray(candidate.steps);
}

export function sanitizeStateCardForCloudSync(
  card: AnchoredStateCard,
  workspaceRoot?: string
): AnchoredStateCard {
  return serializeStateCardJson(card, {
    ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
    maxBytes: MAX_STATE_CARD_UTF8_BYTES
  }).card;
}

export function sanitizePlanForCloudSync(
  plan: AgentPlanSnapshot,
  workspaceRoot?: string
): AgentPlanSnapshot {
  const steps: AgentPlanStep[] = [];
  for (let i = 0; i < plan.steps.length; i += 1) {
    const raw = plan.steps[i];
    if (!raw || typeof raw.title !== 'string') continue;
    const title = scrubPersonalPathsInText(raw.title, workspaceRoot).trim();
    if (!title) continue;
    const status: PlanStepStatus = VALID_PLAN_STATUSES.has(raw.status)
      ? raw.status
      : 'pending';
    steps.push({
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `step_${i + 1}`,
      title: title.slice(0, 280),
      status
    });
  }
  const title =
    typeof plan.title === 'string' && plan.title.trim().length > 0
      ? scrubPersonalPathsInText(plan.title, workspaceRoot).trim().slice(0, 240)
      : undefined;
  return {
    agentId: plan.agentId,
    ...(title !== undefined ? { title } : {}),
    ...(typeof plan.awaitingApproval === 'boolean'
      ? { awaitingApproval: plan.awaitingApproval }
      : {}),
    steps,
    updatedAt:
      typeof plan.updatedAt === 'number' && Number.isFinite(plan.updatedAt)
        ? plan.updatedAt
        : Date.now()
  };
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
    ...(typeof compactionGeneration === 'number' &&
    compactionGeneration > base.compactionGeneration
      ? { compactionGeneration: Math.floor(compactionGeneration) }
      : {}),
    ...(typeof coveredThroughTurn === 'number' &&
    coveredThroughTurn > (base.coveredThroughTurn ?? 0)
      ? { coveredThroughTurn: Math.floor(coveredThroughTurn) }
      : {})
  };
  switch (section) {
    case 'goal':
      if (Array.isArray(value)) next.slot1_goalAndHardConstraintsRef = value.map(String);
      break;
    case 'consensus':
      if (Array.isArray(value)) next.slot2_architecturalConsensus = value.map(String);
      break;
    case 'files':
      if (Array.isArray(value)) {
        next.slot3_modifiedFilesLedger = value as AnchoredStateCard['slot3_modifiedFilesLedger'];
      }
      break;
    case 'ruled_out':
      if (Array.isArray(value)) {
        next.slot4_ruledOutHypothesesAndFixes =
          value as AnchoredStateCard['slot4_ruledOutHypothesesAndFixes'];
      }
      break;
    case 'directives':
      if (Array.isArray(value)) next.slot5_keyUserDirectivesVerbatim = value.map(String);
      break;
    case 'focus':
      if (typeof value === 'string') next.slot6_currentActiveFocus = value;
      break;
    case 'next_steps':
      if (Array.isArray(value)) next.slot7_pendingNextSteps = value.map(String);
      break;
  }
  return next;
}

export async function applyRemoteConversationStateItem(
  ctx: {
    orchestrator: LocalWorkspaceOrchestrator;
    anchors?: CloudStateCardAnchorAccess;
    stateStore: CloudStateStore;
  },
  itemKey: string,
  payload: unknown,
  deleted: boolean
): Promise<void> {
  if (!ctx.anchors?.saveStateCard) return;
  const generalProj = ctx.orchestrator.store.getProject(GENERAL_WORKSPACE_PROJECT_ID);
  if (!generalProj) return;
  const parsedKey = parseConversationStateItemKey(itemKey);
  if (!parsedKey) return;
  const { conversationId, section } = parsedKey;

  if (deleted) {
    if (!section) {
      await ctx.anchors
        .saveStateCard(GENERAL_WORKSPACE_PROJECT_ID, conversationId, emptyAnchoredStateCard())
        .catch(() => undefined);
    }
    return;
  }
  if (!isRecord(payload)) return;

  const existing =
    (await ctx.anchors
      .loadStateCard?.(GENERAL_WORKSPACE_PROJECT_ID, conversationId)
      .catch(() => undefined)) ?? emptyAnchoredStateCard();

  let mergedRaw: AnchoredStateCard;
  if (section) {
    mergedRaw = applySectionPatchToCard(
      existing,
      section,
      payload.value,
      typeof payload.compactionGeneration === 'number' ? payload.compactionGeneration : undefined,
      typeof payload.coveredThroughTurn === 'number' ? payload.coveredThroughTurn : undefined
    );
  } else {
    const incomingCard = (isRecord(payload.card) ? payload.card : payload) as Partial<AnchoredStateCard>;
    mergedRaw = {
      ...existing,
      ...incomingCard,
      compactionGeneration: Math.max(
        existing.compactionGeneration,
        typeof incomingCard.compactionGeneration === 'number' &&
          Number.isFinite(incomingCard.compactionGeneration)
          ? Math.floor(incomingCard.compactionGeneration)
          : 0
      )
    };
  }

  const normalized = sanitizeStateCardForCloudSync(mergedRaw, generalProj.workspaceRoot);
  await ctx.anchors
    .saveStateCard(GENERAL_WORKSPACE_PROJECT_ID, conversationId, normalized)
    .catch(() => undefined);

  if (!section) {
    ctx.stateStore.current.itemDigests[itemCompositeKey('conversation_state', `card:${conversationId}`)] =
      computePayloadDigest({ conversationId, card: normalized });
  }
}

export async function applyRemoteConversationPlanItem(
  ctx: {
    orchestrator: LocalWorkspaceOrchestrator;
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

  if (deleted) {
    const cleared: AgentPlanSnapshot = {
      agentId: conversationId,
      steps: [],
      updatedAt: ctx.stateStore.calibratedNowMs()
    };
    ctx.orchestrator.store.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, cleared);
    return;
  }

  if (!isRecord(payload)) return;
  const candidate = isRecord(payload.plan) ? payload.plan : payload;
  if (!Array.isArray(candidate.steps)) return;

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
    generalProj.workspaceRoot
  );
  ctx.orchestrator.store.upsertAgentPlan(GENERAL_WORKSPACE_PROJECT_ID, normalized);
  ctx.stateStore.current.itemDigests[itemCompositeKey('conversation_plan', `plan:${conversationId}`)] =
    computePayloadDigest({ conversationId, plan: normalized });
}
