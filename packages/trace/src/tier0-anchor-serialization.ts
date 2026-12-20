import type {
  AnchoredStateCard,
  ModifiedFileLedgerEntry,
  RuledOutHypothesisEntry,
  SessionGoalAnchor
} from '@fugue/protocol';

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function validateGoalAnchor(raw: unknown): SessionGoalAnchor {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Corrupted session-goal-anchor.json: expected JSON object');
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj['sessionId'] !== 'string' ||
    typeof obj['initialObjectiveVerbatim'] !== 'string' ||
    !isStringArray(obj['hardConstraintsVerbatim']) ||
    typeof obj['updatedAt'] !== 'number'
  ) {
    throw new Error('Corrupted session-goal-anchor.json: invalid SessionGoalAnchor schema');
  }
  return {
    sessionId: obj['sessionId'],
    initialObjectiveVerbatim: obj['initialObjectiveVerbatim'],
    hardConstraintsVerbatim: [...obj['hardConstraintsVerbatim']],
    updatedAt: obj['updatedAt']
  };
}

export function validateModifiedFileEntry(raw: unknown): ModifiedFileLedgerEntry {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Corrupted state-card.json: invalid ModifiedFileLedgerEntry');
  }
  const entry = raw as Record<string, unknown>;
  if (
    typeof entry['path'] !== 'string' ||
    !isStringArray(entry['symbolsChanged']) ||
    typeof entry['changeSummary'] !== 'string'
  ) {
    throw new Error('Corrupted state-card.json: invalid ModifiedFileLedgerEntry fields');
  }
  return {
    path: entry['path'],
    symbolsChanged: [...entry['symbolsChanged']],
    changeSummary: entry['changeSummary']
  };
}

export function validateRuledOutEntry(raw: unknown): RuledOutHypothesisEntry {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Corrupted state-card.json: invalid RuledOutHypothesisEntry');
  }
  const entry = raw as Record<string, unknown>;
  if (
    typeof entry['issue'] !== 'string' ||
    typeof entry['failedAttempt'] !== 'string' ||
    typeof entry['rootCauseOrResolution'] !== 'string'
  ) {
    throw new Error('Corrupted state-card.json: invalid RuledOutHypothesisEntry fields');
  }
  return {
    issue: entry['issue'],
    failedAttempt: entry['failedAttempt'],
    rootCauseOrResolution: entry['rootCauseOrResolution']
  };
}

export function validateStateCard(raw: unknown): AnchoredStateCard {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Corrupted state-card.json: expected JSON object');
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj['compactionGeneration'] !== 'number' ||
    !Number.isInteger(obj['compactionGeneration']) ||
    obj['compactionGeneration'] < 0 ||
    !isStringArray(obj['slot1_goalAndHardConstraintsRef']) ||
    !isStringArray(obj['slot2_architecturalConsensus']) ||
    !Array.isArray(obj['slot3_modifiedFilesLedger']) ||
    !Array.isArray(obj['slot4_ruledOutHypothesesAndFixes']) ||
    !isStringArray(obj['slot5_keyUserDirectivesVerbatim']) ||
    typeof obj['slot6_currentActiveFocus'] !== 'string' ||
    !isStringArray(obj['slot7_pendingNextSteps'])
  ) {
    throw new Error('Corrupted state-card.json: invalid AnchoredStateCard schema');
  }

  const rawCoveredThroughTurn = obj['coveredThroughTurn'];
  if (
    rawCoveredThroughTurn !== undefined &&
    (typeof rawCoveredThroughTurn !== 'number' ||
      !Number.isInteger(rawCoveredThroughTurn) ||
      rawCoveredThroughTurn < 0)
  ) {
    throw new Error('Corrupted state-card.json: invalid coveredThroughTurn');
  }

  const rawTopicCue = obj['topicCue'];
  if (rawTopicCue !== undefined && typeof rawTopicCue !== 'string') {
    throw new Error('Corrupted state-card.json: invalid topicCue');
  }

  return {
    compactionGeneration: obj['compactionGeneration'],
    slot1_goalAndHardConstraintsRef: [...obj['slot1_goalAndHardConstraintsRef']],
    slot2_architecturalConsensus: [...obj['slot2_architecturalConsensus']],
    slot3_modifiedFilesLedger: obj['slot3_modifiedFilesLedger'].map(validateModifiedFileEntry),
    slot4_ruledOutHypothesesAndFixes:
      obj['slot4_ruledOutHypothesesAndFixes'].map(validateRuledOutEntry),
    slot5_keyUserDirectivesVerbatim: [...obj['slot5_keyUserDirectivesVerbatim']],
    slot6_currentActiveFocus: obj['slot6_currentActiveFocus'],
    slot7_pendingNextSteps: [...obj['slot7_pendingNextSteps']],
    ...(rawCoveredThroughTurn !== undefined ? { coveredThroughTurn: rawCoveredThroughTurn } : {}),
    ...(rawTopicCue !== undefined ? { topicCue: rawTopicCue } : {})
  };
}
