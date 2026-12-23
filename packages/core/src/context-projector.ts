export {
  COMPACT_RESUME_PREFIX,
  DEFAULT_TIER1_ARCHIVE_CHAR_THRESHOLD,
  DEFAULT_TIER1_HOT_TURNS,
  EMERGENCY_ARCHIVE_CHAR_THRESHOLD,
  TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE,
  type ArchiveColdOutputsResult,
  type AssembledSystemContext,
  type EmergencyArchiveOutputsResult,
  type RepairOrphanToolCallsResult
} from './context-projector/types.js';

export {
  buildGlobalStaticPrompt,
  buildToolCallArgsLookup,
  cloneAnchoredStateCard,
  cloneContentBlock,
  cloneMessagesSnapshot,
  cloneSegmentsSnapshot,
  dedupeConstraints,
  ensureLeadingUserAfterCompaction,
  formatReferencedPeerAgentsXml,
  isOnlySyntheticResumeMessage,
  projectMessagesForInference,
  repairOrphanToolCalls
} from './context-projector/message-cloning.js';

export {
  archiveColdToolOutputs,
  buildUserContentBlocks,
  emergencyArchiveToolOutputs,
  evictOldestMessageGroup,
  projectMultimodalMessagesForModel
} from './context-projector/multimodal-and-archival.js';
