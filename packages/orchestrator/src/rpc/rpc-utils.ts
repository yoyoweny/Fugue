import {
  isValidAgentEngineType,
  normalizeExecutionPermissionMode,
  normalizeExplicitReasoningEffort,
  normalizeReasoningEffort,
  type AccessClearanceTier,
  type AgentEngineType,
  type EmbeddingProviderMode,
  type ExecutionPermissionMode,
  type ExplicitReasoningEffort,
  type KnowledgeScope,
  type McpServerTransport,
  type ModelTrustDomain,
  type ProviderDialect,
  type ReasoningEffortLevel,
  type TemporalDocStatus,
  type ThinkingMetadataSource,
  type ThinkingSupportMode,
  type WorkspaceIsolationMode,
  type WorktreeDeleteAction
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import type { StoredBridgeEngineType } from '../runtime-config.js';

export const VALID_CLEARANCE_TIERS = new Set<AccessClearanceTier>([
  'public',
  'internal',
  'confidential'
]);
export const ALL_CLEARANCE_TIERS: readonly AccessClearanceTier[] = [
  'public',
  'internal',
  'confidential'
];
export const VALID_KB_SCOPES = new Set<KnowledgeScope>(['global', 'project']);
export const VALID_EMBEDDING_MODES = new Set<EmbeddingProviderMode>([
  'auto',
  'openai-compat',
  'gemini',
  'hash'
]);
export const VALID_TEMPORAL_STATUSES = new Set<TemporalDocStatus>([
  'active',
  'superseded',
  'archived'
]);
export const VALID_THINKING_SUPPORT = new Set<ThinkingSupportMode>([
  'none',
  'always_on',
  'effort_levels'
]);
export const VALID_THINKING_METADATA_SOURCES = new Set<ThinkingMetadataSource>([
  'remote',
  'catalog',
  'manual'
]);
export const VALID_MCP_TRANSPORTS = new Set<McpServerTransport>(['stdio', 'http']);
export function isSupportedRpcAgentEngineType(value: string): value is AgentEngineType {
  return isValidAgentEngineType(value);
}
export const VALID_ISOLATION_MODES = new Set<WorkspaceIsolationMode>([
  'shared_tree',
  'git_worktree'
]);
export const VALID_WORKTREE_DELETE_ACTIONS = new Set<WorktreeDeleteAction>([
  'prompt',
  'keep',
  'discard'
]);
export const VALID_BRIDGED_ENGINES = new Set<StoredBridgeEngineType>([
  'bridge:codex',
  'bridge:opencode'
]);
export const VALID_DIALECTS = new Set<ProviderDialect>([
  'openai-standard',
  'deepseek-reasoning',
  'qwen-compatible',
  'glm-compatible',
  'minimax-compatible',
  'anthropic-messages',
  'gemini-native'
]);
export const VALID_TRUST_DOMAINS = new Set<ModelTrustDomain>([
  'private_local',
  'enterprise_lan',
  'public_cloud',
  'external_bridge'
]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readRpcRequiredString(params: Record<string, unknown>, field: string): string {
  const val = params[field];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new OrchestratorValidationError(`RPC parameter "${field}" must be a non-empty string.`);
  }
  return val;
}

export function readRpcOptionalString(
  params: Record<string, unknown>,
  field: string
): string | undefined {
  const val = params[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new OrchestratorValidationError(`RPC parameter "${field}" must be a string.`);
  }
  return val;
}

export function readRpcOptionalFiniteNumber(
  params: Record<string, unknown>,
  field: string
): number | undefined {
  const val = params[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new OrchestratorValidationError(`RPC parameter "${field}" must be a finite number.`);
  }
  return val;
}

export function readRpcOptionalBoolean(
  params: Record<string, unknown>,
  field: string
): boolean | undefined {
  const val = params[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'boolean') {
    throw new OrchestratorValidationError(`RPC parameter "${field}" must be a boolean.`);
  }
  return val;
}

export function readRpcOptionalClearanceTiers(
  params: Record<string, unknown>,
  field = 'allowedTiers'
): AccessClearanceTier[] | undefined {
  const val = params[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (!Array.isArray(val) || val.length === 0) {
    throw new OrchestratorValidationError(
      `RPC parameter "${field}" must be a non-empty array of clearance tiers.`
    );
  }
  const out: AccessClearanceTier[] = [];
  for (const item of val) {
    if (typeof item !== 'string' || !VALID_CLEARANCE_TIERS.has(item as AccessClearanceTier)) {
      throw new OrchestratorValidationError(
        `Invalid clearance tier in "${field}": ${String(item)}`
      );
    }
    out.push(item as AccessClearanceTier);
  }
  return out;
}

export function readRpcOptionalPermissionMode(
  params: Record<string, unknown>,
  field = 'permissionMode'
): ExecutionPermissionMode | undefined {
  const val = readRpcOptionalString(params, field);
  if (val === undefined) {
    return undefined;
  }
  const normalized = normalizeExecutionPermissionMode(val);
  if (!normalized) {
    throw new OrchestratorValidationError(
      `RPC parameter "${field}" must be one of auto|ask|full_auto, got "${val}".`
    );
  }
  return normalized;
}

export function readRpcOptionalStringArray(
  params: Record<string, unknown>,
  field: string
): string[] | undefined {
  const val = params[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (!Array.isArray(val) || !val.every((item): item is string => typeof item === 'string')) {
    throw new OrchestratorValidationError(`RPC parameter "${field}" must be an array of strings.`);
  }
  return val;
}

export function readRpcOptionalStringRecord(
  params: Record<string, unknown>,
  field: string
): Record<string, string> | undefined {
  const val = params[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (!isRecord(val)) {
    throw new OrchestratorValidationError(
      `RPC parameter "${field}" must be a string key-value object.`
    );
  }
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(val)) {
    if (typeof entry !== 'string') {
      throw new OrchestratorValidationError(
        `RPC parameter "${field}.${key}" must be a string.`
      );
    }
    out[key] = entry;
  }
  return out;
}

export function readRpcOptionalReasoningEffort(
  params: Record<string, unknown>,
  field = 'reasoningEffort'
): ReasoningEffortLevel | undefined {
  const val = readRpcOptionalString(params, field);
  if (val === undefined) {
    return undefined;
  }
  const normalized = normalizeReasoningEffort(val);
  if (!normalized) {
    throw new OrchestratorValidationError(
      `RPC parameter "${field}" must be one of default|none|minimal|low|medium|high|xhigh|max, got "${val}".`
    );
  }
  return normalized;
}

export function readRpcOptionalSupportedEfforts(
  params: Record<string, unknown>,
  field = 'supportedReasoningEfforts'
): ExplicitReasoningEffort[] | undefined {
  const val = params[field];
  if (val === undefined || val === null) {
    return undefined;
  }
  if (!Array.isArray(val)) {
    throw new OrchestratorValidationError(
      `RPC parameter "${field}" must be an array of explicit reasoning effort tiers.`
    );
  }
  const out: ExplicitReasoningEffort[] = [];
  for (const item of val) {
    const normalized = normalizeExplicitReasoningEffort(item);
    if (!normalized) {
      throw new OrchestratorValidationError(
        `Invalid reasoning effort tier in "${field}": ${String(item)}`
      );
    }
    if (!out.includes(normalized)) {
      out.push(normalized);
    }
  }
  return out;
}

export function readRpcOptionalExplicitEffort(
  params: Record<string, unknown>,
  field = 'defaultReasoningEffort'
): ExplicitReasoningEffort | undefined {
  const val = readRpcOptionalString(params, field);
  if (val === undefined) {
    return undefined;
  }
  const normalized = normalizeExplicitReasoningEffort(val);
  if (!normalized) {
    throw new OrchestratorValidationError(
      `Invalid reasoning effort value in "${field}": "${val}".`
    );
  }
  return normalized;
}

export function readRpcOptionalWorktreeDeleteAction(
  params: Record<string, unknown>,
  field = 'worktreeAction'
): WorktreeDeleteAction | undefined {
  const val = readRpcOptionalString(params, field);
  if (val === undefined) {
    return undefined;
  }
  const trimmed = val.trim() as WorktreeDeleteAction;
  if (!VALID_WORKTREE_DELETE_ACTIONS.has(trimmed)) {
    throw new OrchestratorValidationError(
      `RPC parameter "${field}" must be prompt|keep|discard, got "${val}".`
    );
  }
  return trimmed;
}
