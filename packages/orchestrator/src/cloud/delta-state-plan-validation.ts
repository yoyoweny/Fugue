import {
  MAX_STATE_CARD_UTF8_BYTES,
  scrubPersonalPathsInText,
  serializeStateCardJson,
  truncateCharsSafe,
  utf8ByteLength
} from '@fugue/client-core';
import type {
  AccessClearanceTier,
  AgentPlanSnapshot,
  AgentPlanStep,
  AnchoredStateCard,
  PlanStepStatus
} from '@fugue/protocol';
import { sanitizeStateCardForClearance } from '../mcp-memory/session-extractors.js';
import {
  detectExceedingClearanceTier,
  mergeClearanceTier
} from '../session/clearance-guard.js';
import { isRecord, type CloudKnowledgeClearanceReader } from './types.js';

export type StateCardSectionName =
  | 'goal'
  | 'consensus'
  | 'files'
  | 'ruled_out'
  | 'directives'
  | 'focus'
  | 'next_steps';

export const ALL_STATE_CARD_SECTIONS: readonly StateCardSectionName[] = [
  'goal',
  'consensus',
  'files',
  'ruled_out',
  'directives',
  'focus',
  'next_steps'
];

const VALID_CARD_SECTIONS = new Set<string>(ALL_STATE_CARD_SECTIONS);
const VALID_PLAN_STATUSES = new Set<PlanStepStatus>([
  'pending',
  'in_progress',
  'completed',
  'skipped'
]);
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const MAX_CLOUD_PLAN_STEPS = 50;
const MAX_CLOUD_PLAN_UTF8_BYTES = 16_384;
const CLOUD_SYNC_ALLOWED_TIERS: readonly AccessClearanceTier[] = ['public'];
const CLOUD_SYNC_ALLOWED_SET = new Set<AccessClearanceTier>(CLOUD_SYNC_ALLOWED_TIERS);

export interface CloudClearanceMaps {
  docClearances: ReadonlyMap<string, AccessClearanceTier>;
  lineageClearances: ReadonlyMap<string, AccessClearanceTier>;
}

const EMPTY_CLEARANCE_MAPS: CloudClearanceMaps = {
  docClearances: new Map(),
  lineageClearances: new Map()
};

export interface ParsedConversationStateKey {
  conversationId: string;
  section?: StateCardSectionName;
}

export function isSafeCloudPathSegment(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 160 &&
    value !== '.' &&
    value !== '..' &&
    SAFE_SEGMENT_RE.test(value)
  );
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
        return isSafeCloudPathSegment(convId)
          ? { conversationId: convId, section: maybeSection as StateCardSectionName }
          : null;
      }
    }
    const convId = rest.trim();
    return isSafeCloudPathSegment(convId) ? { conversationId: convId } : null;
  }
  return isSafeCloudPathSegment(trimmed) ? { conversationId: trimmed } : null;
}

export function parseConversationPlanItemKey(itemKey: string): string | null {
  const trimmed = itemKey.trim();
  if (!trimmed) return null;
  const raw = trimmed.startsWith('plan:') ? trimmed.slice('plan:'.length).trim() : trimmed;
  return isSafeCloudPathSegment(raw) ? raw : null;
}

function isStringArray(raw: unknown): raw is string[] {
  return Array.isArray(raw) && raw.every((item) => typeof item === 'string');
}

function isModifiedFilesArray(raw: unknown): boolean {
  return (
    Array.isArray(raw) &&
    raw.every(
      (item) =>
        isRecord(item) &&
        typeof item.path === 'string' &&
        (item.symbolsChanged === undefined || isStringArray(item.symbolsChanged)) &&
        (item.changeSummary === undefined || typeof item.changeSummary === 'string')
    )
  );
}

function isRuledOutArray(raw: unknown): boolean {
  return (
    Array.isArray(raw) &&
    raw.every(
      (item) =>
        isRecord(item) &&
        typeof item.issue === 'string' &&
        (item.failedAttempt === undefined || typeof item.failedAttempt === 'string') &&
        (item.rootCauseOrResolution === undefined || typeof item.rootCauseOrResolution === 'string')
    )
  );
}

export function isValidSectionValue(section: StateCardSectionName, value: unknown): boolean {
  switch (section) {
    case 'goal':
    case 'consensus':
    case 'directives':
    case 'next_steps':
      return isStringArray(value);
    case 'files':
      return isModifiedFilesArray(value);
    case 'ruled_out':
      return isRuledOutArray(value);
    case 'focus':
      return typeof value === 'string';
  }
}

function isStrictWholeStateCard(raw: unknown): raw is Partial<AnchoredStateCard> {
  if (!isRecord(raw)) return false;
  let recognizedSlots = 0;
  if ('compactionGeneration' in raw) {
    if (
      typeof raw.compactionGeneration !== 'number' ||
      !Number.isInteger(raw.compactionGeneration) ||
      raw.compactionGeneration < 0
    ) {
      return false;
    }
  }
  if ('coveredThroughTurn' in raw && raw.coveredThroughTurn !== undefined) {
    if (
      typeof raw.coveredThroughTurn !== 'number' ||
      !Number.isInteger(raw.coveredThroughTurn) ||
      raw.coveredThroughTurn < 0
    ) {
      return false;
    }
  }
  if ('topicCue' in raw && raw.topicCue !== undefined && typeof raw.topicCue !== 'string') {
    return false;
  }
  const listFields = [
    'slot1_goalAndHardConstraintsRef',
    'slot2_architecturalConsensus',
    'slot5_keyUserDirectivesVerbatim',
    'slot7_pendingNextSteps'
  ] as const;
  for (const field of listFields) {
    if (field in raw) {
      if (!isStringArray(raw[field])) return false;
      recognizedSlots += 1;
    }
  }
  if ('slot3_modifiedFilesLedger' in raw) {
    if (!isModifiedFilesArray(raw.slot3_modifiedFilesLedger)) return false;
    recognizedSlots += 1;
  }
  if ('slot4_ruledOutHypothesesAndFixes' in raw) {
    if (!isRuledOutArray(raw.slot4_ruledOutHypothesesAndFixes)) return false;
    recognizedSlots += 1;
  }
  if ('slot6_currentActiveFocus' in raw) {
    if (typeof raw.slot6_currentActiveFocus !== 'string') return false;
    recognizedSlots += 1;
  }
  return recognizedSlots > 0;
}

/**
 * Strict runtime schema validator BEFORE LWW metadata mutation so malformed or hostile
 * remote `conversation_state` payloads never crash `syncNow()` or poison `itemVersions`.
 */
export function isValidRemoteConversationStatePayload(
  itemKey: string,
  payload: unknown,
  deleted: boolean
): boolean {
  const parsedKey = parseConversationStateItemKey(itemKey);
  if (!parsedKey) return false;
  if (isRecord(payload) && 'conversationId' in payload && payload.conversationId !== undefined) {
    if (typeof payload.conversationId !== 'string' || payload.conversationId.trim() !== parsedKey.conversationId) {
      return false;
    }
  }
  if (deleted) return true;
  if (!isRecord(payload)) return false;
  if (parsedKey.section) {
    if (!('value' in payload) || !isValidSectionValue(parsedKey.section, payload.value)) {
      return false;
    }
    if (
      'compactionGeneration' in payload &&
      payload.compactionGeneration !== undefined &&
      (typeof payload.compactionGeneration !== 'number' ||
        !Number.isInteger(payload.compactionGeneration) ||
        payload.compactionGeneration < 0)
    ) {
      return false;
    }
    if (
      'coveredThroughTurn' in payload &&
      payload.coveredThroughTurn !== undefined &&
      (typeof payload.coveredThroughTurn !== 'number' ||
        !Number.isInteger(payload.coveredThroughTurn) ||
        payload.coveredThroughTurn < 0)
    ) {
      return false;
    }
    return true;
  }
  const candidate = 'card' in payload ? payload.card : payload;
  return isStrictWholeStateCard(candidate);
}

/**
 * Strict runtime schema validator BEFORE LWW metadata mutation for `conversation_plan`.
 */
export function isValidRemoteConversationPlanPayload(
  itemKey: string,
  payload: unknown,
  deleted: boolean
): boolean {
  const parsedConvId = parseConversationPlanItemKey(itemKey);
  if (!parsedConvId) return false;
  if (isRecord(payload) && 'conversationId' in payload && payload.conversationId !== undefined) {
    if (typeof payload.conversationId !== 'string' || payload.conversationId.trim() !== parsedConvId) {
      return false;
    }
  }
  if (deleted) return true;
  if (!isRecord(payload)) return false;
  const candidate = 'plan' in payload ? payload.plan : payload;
  if (!isRecord(candidate) || !Array.isArray(candidate.steps)) return false;
  if ('agentId' in candidate && candidate.agentId !== undefined) {
    if (typeof candidate.agentId !== 'string' || candidate.agentId.trim() !== parsedConvId) {
      return false;
    }
  }
  if ('title' in candidate && candidate.title !== undefined && typeof candidate.title !== 'string') {
    return false;
  }
  if (
    'awaitingApproval' in candidate &&
    candidate.awaitingApproval !== undefined &&
    typeof candidate.awaitingApproval !== 'boolean'
  ) {
    return false;
  }
  return candidate.steps.every(
    (step) =>
      isRecord(step) &&
      typeof step.title === 'string' &&
      (step.id === undefined || typeof step.id === 'string') &&
      (step.status === undefined || typeof step.status === 'string')
  );
}

export async function loadCloudClearanceMaps(
  knowledge?: CloudKnowledgeClearanceReader,
  _projectId?: string
): Promise<CloudClearanceMaps> {
  if (!knowledge?.listCollections || !knowledge?.listDocuments) {
    return EMPTY_CLEARANCE_MAPS;
  }
  const docClearances = new Map<string, AccessClearanceTier>();
  const lineageClearances = new Map<string, AccessClearanceTier>();
  try {
    // Scan BOTH global and project-scoped KB collections so standalone threads never leak global confidential docs.
    const collections = await knowledge.listCollections();
    for (const col of collections) {
      const docs = await knowledge.listDocuments(col.collectionId);
      for (const doc of docs) {
        mergeClearanceTier(docClearances, doc.docId, doc.accessTier);
        mergeClearanceTier(lineageClearances, doc.lineageId, doc.accessTier);
      }
    }
  } catch {
    // Best-effort KB clearance scan; marker-based redaction still applies.
  }
  return { docClearances, lineageClearances };
}

function cleanCloudText(
  text: string,
  workspaceRoot: string | undefined,
  clearance: CloudClearanceMaps,
  maxChars: number
): string {
  const scrubbed = scrubPersonalPathsInText(text, workspaceRoot).trim();
  if (!scrubbed) return '';
  const tier = detectExceedingClearanceTier(
    scrubbed,
    CLOUD_SYNC_ALLOWED_SET,
    clearance.docClearances,
    clearance.lineageClearances
  );
  if (tier) {
    return `[REDACTED: requires "${tier}" clearance]`;
  }
  return truncateCharsSafe(scrubbed, maxChars, '...');
}

export function sanitizeStateCardForCloudSync(
  card: AnchoredStateCard,
  workspaceRoot?: string,
  clearance: CloudClearanceMaps = EMPTY_CLEARANCE_MAPS
): AnchoredStateCard {
  const redacted = sanitizeStateCardForClearance(
    card,
    workspaceRoot ?? '',
    CLOUD_SYNC_ALLOWED_TIERS,
    clearance.docClearances,
    clearance.lineageClearances
  );
  return serializeStateCardJson(redacted, {
    ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
    maxBytes: MAX_STATE_CARD_UTF8_BYTES
  }).card;
}

export function sanitizePlanForCloudSync(
  plan: AgentPlanSnapshot,
  workspaceRoot?: string,
  clearance: CloudClearanceMaps = EMPTY_CLEARANCE_MAPS
): AgentPlanSnapshot {
  const steps: AgentPlanStep[] = [];
  for (let i = 0; i < plan.steps.length && steps.length < MAX_CLOUD_PLAN_STEPS; i += 1) {
    const raw = plan.steps[i];
    if (!raw || typeof raw.title !== 'string') continue;
    const title = cleanCloudText(raw.title, workspaceRoot, clearance, 280);
    if (!title) continue;
    const status: PlanStepStatus = VALID_PLAN_STATUSES.has(raw.status) ? raw.status : 'pending';
    const rawId = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `step_${i + 1}`;
    steps.push({
      id: truncateCharsSafe(rawId, 64, ''),
      title,
      status
    });
  }
  const title =
    typeof plan.title === 'string' && plan.title.trim().length > 0
      ? cleanCloudText(plan.title, workspaceRoot, clearance, 240)
      : undefined;
  const result: AgentPlanSnapshot = {
    agentId: plan.agentId,
    ...(title ? { title } : {}),
    ...(typeof plan.awaitingApproval === 'boolean'
      ? { awaitingApproval: plan.awaitingApproval }
      : {}),
    steps,
    updatedAt:
      typeof plan.updatedAt === 'number' && Number.isFinite(plan.updatedAt)
        ? plan.updatedAt
        : Date.now()
  };
  while (result.steps.length > 0 && utf8ByteLength(JSON.stringify(result)) > MAX_CLOUD_PLAN_UTF8_BYTES) {
    result.steps.pop();
  }
  if (result.title && utf8ByteLength(JSON.stringify(result)) > MAX_CLOUD_PLAN_UTF8_BYTES) {
    result.title = truncateCharsSafe(result.title, 80, '...');
  }
  return result;
}
