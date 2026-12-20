import { truncateCharsSafe } from '@fugue/client-core';
import {
  isValidAgentEngineType,
  type AccessClearanceTier,
  type AgentPlanSnapshot,
  type AnchoredStateCard,
  type CanonicalMessage,
  type CrossEngineHandoffMode,
  type MessageOriginEngineType,
  type PersistedHandoffSummary
} from '@fugue/protocol';
import { isRecord } from './types.js';
import {
  CLEARANCE_RANK,
  detectExceedingClearanceTier,
  sanitizeMessagesForModelClearance
} from '../session/clearance-guard.js';
import {
  extractDeterministicSignals,
  extractFirstUserObjective
} from '../session/state-card-signals.js';
import {
  sanitizePlanForCloudSync,
  sanitizeStateCardForCloudSync,
  type CloudClearanceMaps
} from './delta-state-plan-validation.js';

const CLOUD_ALLOWED_TIERS: readonly AccessClearanceTier[] = ['public'];
const CLOUD_ALLOWED_SET = new Set<AccessClearanceTier>(CLOUD_ALLOWED_TIERS);

export interface CloudConversationClearanceAudit {
  sanitizedMessages: CanonicalMessage[];
  firstTaintedTurn?: number;
  firstTaintedMsgIndex?: number;
  highestTaintedTier?: AccessClearanceTier;
}

function higherTier(
  a: AccessClearanceTier | undefined,
  b: AccessClearanceTier | undefined
): AccessClearanceTier | undefined {
  if (!a) return b;
  if (!b) return a;
  return CLEARANCE_RANK[b] > CLEARANCE_RANK[a] ? b : a;
}

/**
 * Audits a conversation's canonical history against the strict `public`-only Cloud Sync
 * clearance ceiling. Once any turn touches `internal` or `confidential` KB data, both that
 * turn and any subsequent assistant replies (which may paraphrase the restricted KB content
 * from a `private_local` model's context without repeating literal `docId` tags) are redacted.
 */
export function auditConversationForCloudSync(
  messages: readonly CanonicalMessage[],
  clearance: CloudClearanceMaps
): CloudConversationClearanceAudit {
  let firstTaintedTurn: number | undefined;
  let firstTaintedMsgIndex: number | undefined;
  let highestTaintedTier: AccessClearanceTier | undefined;

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!;
    for (const block of msg.blocks) {
      let tier: AccessClearanceTier | undefined;
      if (block.type === 'tool_result') {
        tier = detectExceedingClearanceTier(
          block.content,
          CLOUD_ALLOWED_SET,
          clearance.docClearances,
          clearance.lineageClearances
        );
      } else if (block.type === 'tool_call') {
        tier = detectExceedingClearanceTier(
          JSON.stringify(block.args),
          CLOUD_ALLOWED_SET,
          clearance.docClearances,
          clearance.lineageClearances
        );
      } else if (block.type === 'text') {
        tier = detectExceedingClearanceTier(
          block.text,
          CLOUD_ALLOWED_SET,
          clearance.docClearances,
          clearance.lineageClearances
        );
      } else if (block.type === 'thinking') {
        tier = detectExceedingClearanceTier(
          block.thinking,
          CLOUD_ALLOWED_SET,
          clearance.docClearances,
          clearance.lineageClearances
        );
      }
      if (tier) {
        highestTaintedTier = higherTier(highestTaintedTier, tier);
        if (firstTaintedMsgIndex === undefined) {
          firstTaintedMsgIndex = i;
        }
        if (firstTaintedTurn === undefined || msg.turnIndex < firstTaintedTurn) {
          firstTaintedTurn = msg.turnIndex;
        }
      }
    }
  }

  const baseSanitized = sanitizeMessagesForModelClearance({
    messages,
    allowedTiers: CLOUD_ALLOWED_TIERS,
    activeModelId: 'cloud-sync',
    docClearances: clearance.docClearances,
    lineageClearances: clearance.lineageClearances
  }).messages;

  if (
    firstTaintedTurn === undefined ||
    firstTaintedMsgIndex === undefined ||
    highestTaintedTier === undefined
  ) {
    return { sanitizedMessages: baseSanitized };
  }

  const taintTier = highestTaintedTier;
  const redactText = `[REDACTED: requires "${taintTier}" clearance]`;
  const sanitizedMessages: CanonicalMessage[] = baseSanitized.map((msg, idx) => {
    // Only messages strictly preceding the first tainting message index (`idx < firstTaintedMsgIndex`)
    // remain unredacted (already direct-leak checked by `baseSanitized`). Any message at or after
    // `firstTaintedMsgIndex`—including same-turn trailing steered `user` prompts—is fully redacted.
    if (idx < firstTaintedMsgIndex! && msg.turnIndex <= firstTaintedTurn!) {
      return msg;
    }
    return {
      ...msg,
      blocks: msg.blocks.map((block) => {
        if (block.type === 'text') {
          return { type: 'text', text: redactText };
        }
        if (block.type === 'thinking') {
          return { type: 'thinking', thinking: redactText };
        }
        if (block.type === 'tool_call') {
          return {
            type: 'tool_call',
            callId: block.callId,
            toolName: block.toolName,
            args: { _redacted: redactText }
          };
        }
        if (block.type === 'tool_result') {
          return {
            type: 'tool_result',
            callId: block.callId,
            toolName: block.toolName,
            isError: block.isError,
            content: redactText
          };
        }
        return block;
      })
    };
  });

  return { sanitizedMessages, firstTaintedTurn, firstTaintedMsgIndex, highestTaintedTier: taintTier };
}

export function sanitizeStandaloneUserTextForCloud(
  text: string,
  priorMessages: readonly CanonicalMessage[],
  clearance: CloudClearanceMaps
): string {
  const directTier = detectExceedingClearanceTier(
    text,
    CLOUD_ALLOWED_SET,
    clearance.docClearances,
    clearance.lineageClearances
  );
  const audit = auditConversationForCloudSync(priorMessages, clearance);
  const effectiveTier = higherTier(directTier, audit.highestTaintedTier);
  if (effectiveTier) {
    return `[REDACTED: requires "${effectiveTier}" clearance]`;
  }
  return text;
}

export function sanitizeStateCardForCloudWithAudit(
  rawCard: AnchoredStateCard,
  audit: CloudConversationClearanceAudit,
  workspaceRoot: string | undefined,
  clearance: CloudClearanceMaps
): AnchoredStateCard {
  if (audit.firstTaintedTurn === undefined || audit.highestTaintedTier === undefined) {
    return sanitizeStateCardForCloudSync(rawCard, workspaceRoot, clearance);
  }
  const redactTag = `[REDACTED: requires "${audit.highestTaintedTier}" clearance]`;
  const signals = extractDeterministicSignals({
    messages: audit.sanitizedMessages,
    workspaceRoot: workspaceRoot ?? '',
    sinceTurn: 0,
    prevRuledOut: []
  });
  const objective = extractFirstUserObjective(audit.sanitizedMessages);
  const rebuilt: AnchoredStateCard = {
    compactionGeneration: rawCard.compactionGeneration,
    ...(rawCard.coveredThroughTurn !== undefined
      ? { coveredThroughTurn: rawCard.coveredThroughTurn }
      : {}),
    slot1_goalAndHardConstraintsRef: objective ? [truncateCharsSafe(objective, 600, '...')] : [],
    slot2_architecturalConsensus: signals.engineSwitches,
    slot3_modifiedFilesLedger: signals.modifiedFiles,
    slot4_ruledOutHypothesesAndFixes: signals.newRuledOut,
    slot5_keyUserDirectivesVerbatim: signals.userDirectives,
    slot6_currentActiveFocus: signals.latestFocus || redactTag,
    slot7_pendingNextSteps: []
  };
  return sanitizeStateCardForCloudSync(rebuilt, workspaceRoot, clearance);
}

export function sanitizePlanForCloudWithAudit(
  rawPlan: AgentPlanSnapshot,
  audit: CloudConversationClearanceAudit,
  workspaceRoot: string | undefined,
  clearance: CloudClearanceMaps
): AgentPlanSnapshot {
  if (audit.firstTaintedTurn === undefined || audit.highestTaintedTier === undefined) {
    return sanitizePlanForCloudSync(rawPlan, workspaceRoot, clearance);
  }
  const redactTag = `[REDACTED: requires "${audit.highestTaintedTier}" clearance]`;
  const redactedPlan: AgentPlanSnapshot = {
    ...rawPlan,
    ...(rawPlan.title !== undefined ? { title: redactTag } : {}),
    steps: rawPlan.steps.map((step) => ({
      ...step,
      title: redactTag
    }))
  };
  return sanitizePlanForCloudSync(redactedPlan, workspaceRoot, clearance);
}

const VALID_HANDOFF_MODES = new Set<CrossEngineHandoffMode>([
  'reuse_warm',
  'delta_catchup',
  'full_projection'
]);

export function sanitizeRemoteHandoffSummary(raw: unknown): PersistedHandoffSummary | undefined {
  if (!isRecord(raw)) return undefined;
  if (
    typeof raw.syncedTurnCount !== 'number' ||
    !Number.isInteger(raw.syncedTurnCount) ||
    raw.syncedTurnCount < 0 ||
    raw.syncedTurnCount > 100_000
  ) {
    return undefined;
  }
  if (
    typeof raw.handoffMode !== 'string' ||
    !VALID_HANDOFF_MODES.has(raw.handoffMode as CrossEngineHandoffMode)
  ) {
    return undefined;
  }
  let fromEngineType: MessageOriginEngineType | undefined;
  if (raw.fromEngineType !== undefined) {
    if (typeof raw.fromEngineType !== 'string') return undefined;
    const clean = raw.fromEngineType.trim();
    if (clean !== 'direct' && !isValidAgentEngineType(clean)) return undefined;
    fromEngineType = clean as MessageOriginEngineType;
  }
  let fromModelId: string | undefined;
  if (raw.fromModelId !== undefined) {
    if (typeof raw.fromModelId !== 'string') return undefined;
    const clean = raw.fromModelId.trim().slice(0, 160);
    if (clean.length > 0) fromModelId = clean;
  }
  return {
    syncedTurnCount: raw.syncedTurnCount,
    handoffMode: raw.handoffMode as CrossEngineHandoffMode,
    ...(fromEngineType !== undefined ? { fromEngineType } : {}),
    ...(fromModelId !== undefined ? { fromModelId } : {})
  };
}
