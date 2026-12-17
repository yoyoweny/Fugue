import type { CanonicalMessage, SystemPromptSegment } from '@fugue/protocol';

export const COMPACT_RESUME_PREFIX = '[Session compacted into Tier-2 Anchored State Card';
export const DEFAULT_TIER1_HOT_TURNS = 6;
export const DEFAULT_TIER1_ARCHIVE_CHAR_THRESHOLD = 3_000;
export const EMERGENCY_ARCHIVE_CHAR_THRESHOLD = 300;
export const EMERGENCY_INLINE_TRUNCATE_MAX_CHARS = 600;
export const TOOL_INTERRUPTED_BY_APP_RESTART_NOTICE =
  'TOOL_INTERRUPTED_BY_APP_RESTART: The application restarted or stopped before this tool call finished. Check current workspace state if needed and continue.';

export interface RepairOrphanToolCallsResult {
  messages: CanonicalMessage[];
  repairedCount: number;
  repairedCallIds: string[];
}

export interface AssembledSystemContext {
  segments: SystemPromptSegment[];
  flatPrompt: string;
  breakpoints: number[];
}

export interface ArchiveColdOutputsResult {
  archivedCallIds: string[];
  reclaimedChars: number;
  warnings: string[];
}

export interface EmergencyArchiveOutputsResult {
  archivedCount: number;
  reclaimedChars: number;
  warnings: string[];
}
