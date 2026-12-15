export interface SessionGoalAnchor {
  sessionId: string;
  initialObjectiveVerbatim: string;
  hardConstraintsVerbatim: string[];
  updatedAt: number;
}

export interface ModifiedFileLedgerEntry {
  path: string;
  symbolsChanged: string[];
  changeSummary: string;
}

export interface RuledOutHypothesisEntry {
  issue: string;
  failedAttempt: string;
  rootCauseOrResolution: string;
}

/**
 * Tier-2 7-Slot Incremental State Card avoiding lossy summary-of-summaries decay.
 */
export interface AnchoredStateCard {
  compactionGeneration: number;
  slot1_goalAndHardConstraintsRef: string[];
  slot2_architecturalConsensus: string[];
  slot3_modifiedFilesLedger: ModifiedFileLedgerEntry[];
  slot4_ruledOutHypothesesAndFixes: RuledOutHypothesisEntry[];
  slot5_keyUserDirectivesVerbatim: string[];
  slot6_currentActiveFocus: string;
  slot7_pendingNextSteps: string[];
  /** Optional highest canonical turnIndex covered by this state card projection. */
  coveredThroughTurn?: number;
  /** Optional short topic cue summarizing the covered span for fast cross-topic recall. */
  topicCue?: string;
}

export interface ArchivedPayloadStub {
  callId: string;
  toolName: string;
  originalCharCount: number;
  originalLineCount: number;
  headPreview: string;
  tailPreview: string;
  artifactPath: string;
}
