import {
  buildScopedModelKey,
  normalizeExecutionPermissionMode,
  validateSweetSpotConfig,
  type CloudSyncItemKind,
  type EmbeddingProviderConfig,
  type ExecutionPermissionPolicy,
  type GeneralUserPreferences,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderModelConfigItem
} from '@fugue/protocol';
import { sanitizeEmbeddingConfigInput } from '../runtime-config/mcp-sanitizer.js';
import { normalizeModelConfig } from '../runtime-config/model-config.js';
import type { ConfiguredModelLookupScope, RuntimeSettingsStore } from '../runtime-config.js';
import { sanitizeSkillSlug, type SkillsManager } from '../skills-manager.js';
import { normalizeProviderId, requireProvider, validateCredential } from '../vault/validators.js';
import {
  parseConversationPlanItemKey,
  parseConversationStateItemKey
} from './delta-state-plan.js';
import { isRecord } from './types.js';

export type PreferenceSubKey = 'general' | 'permissions' | 'embedding';

export interface ResolvedModelDeletionScope extends ConfiguredModelLookupScope {
  modelId: string;
}

export interface NormalizedRemoteItemTarget {
  normalizedItemKey: string;
  normalizedModel?: ProviderModelConfigItem;
  modelScope?: ResolvedModelDeletionScope;
}

export interface StrictPreferencePatch {
  subKey: PreferenceSubKey;
  generalPatch?: Partial<GeneralUserPreferences>;
  permissionPatch?: Partial<ExecutionPermissionPolicy>;
  embeddingPatch?: EmbeddingProviderConfig;
}

const VALID_PREFERENCE_SUB_KEYS = new Set<string>(['general', 'permissions', 'embedding']);
const GENERAL_PREF_KEYS = new Set<string>([
  'customInstructions', 'defaultExpandThinking', 'desktopNotifications', 'swarmMaxWorkers',
  'updateChannel', 'anonymousDiagnosticsEnabled', 'autoProbeLocalAcpOnBoot', 'shareCrossEngineMemory'
]);
const PERMISSION_POLICY_KEYS = new Set<string>([
  'mode', 'workspaceWritePolicy', 'allowSafeReadOnlyShell', 'allowedCommandPrefixes', 'deniedCommandPatterns'
]);
const EMBEDDING_CONFIG_KEYS = new Set<string>([
  'mode', 'baseUrl', 'model', 'credentialProviderId', 'dimensions'
]);

function safeNormalizeProviderId(rawKey: string): string | undefined {
  try {
    return normalizeProviderId(rawKey);
  } catch {
    return undefined;
  }
}

function parseScopedModelKey(rawKey: string): {
  scopedKey: string;
  accountId: string;
  baseUrl: string;
  modelId: string;
} | null {
  const trimmed = rawKey.trim();
  const firstSep = trimmed.indexOf('::');
  if (firstSep <= 0) return null;
  const secondSep = trimmed.indexOf('::', firstSep + 2);
  if (secondSep < firstSep + 2) return null;
  const accountId = trimmed.slice(0, firstSep).trim().toLowerCase();
  const baseUrl = trimmed.slice(firstSep + 2, secondSep).trim();
  const modelId = trimmed.slice(secondSep + 2).trim();
  if (!accountId || !modelId) return null;
  const scopedKey = buildScopedModelKey({ modelId, accountId, baseUrl });
  return { scopedKey, accountId, baseUrl, modelId };
}

function buildPayloadModelScope(payload: Record<string, unknown>): {
  scopedKey: string;
  scope: ResolvedModelDeletionScope;
} | null {
  if (typeof payload.modelId !== 'string' || !payload.modelId.trim()) return null;
  const modelId = payload.modelId.trim();
  const providerId = typeof payload.providerId === 'string' ? payload.providerId : undefined;
  const provider = typeof payload.provider === 'string' ? (payload.provider as ProviderFamily) : undefined;
  const dialect = typeof payload.dialect === 'string' ? (payload.dialect as ProviderDialect) : undefined;
  const baseUrl = typeof payload.baseUrl === 'string' ? payload.baseUrl : undefined;
  const scopedKey = buildScopedModelKey({ modelId, providerId, provider, dialect, baseUrl });
  return {
    scopedKey,
    scope: {
      modelId,
      ...(providerId !== undefined ? { providerId } : {}),
      ...(provider !== undefined ? { provider } : {}),
      ...(dialect !== undefined ? { dialect } : {}),
      ...(baseUrl !== undefined ? { baseUrl } : {})
    }
  };
}

function isValidGeneralPreferenceField(key: string, value: unknown): boolean {
  switch (key) {
    case 'customInstructions':
      return typeof value === 'string';
    case 'defaultExpandThinking':
    case 'desktopNotifications':
    case 'anonymousDiagnosticsEnabled':
    case 'autoProbeLocalAcpOnBoot':
    case 'shareCrossEngineMemory':
      return typeof value === 'boolean';
    case 'swarmMaxWorkers':
      return typeof value === 'number' && Number.isInteger(value) && value >= 3 && value <= 8;
    case 'updateChannel':
      return value === 'stable' || value === 'beta';
    default:
      return false;
  }
}

function isValidPermissionPolicyField(key: string, value: unknown): boolean {
  switch (key) {
    case 'mode':
      return typeof value === 'string' && normalizeExecutionPermissionMode(value) !== undefined;
    case 'workspaceWritePolicy':
      return value === 'auto' || value === 'ask';
    case 'allowSafeReadOnlyShell':
      return typeof value === 'boolean';
    case 'allowedCommandPrefixes':
    case 'deniedCommandPatterns':
      return Array.isArray(value) && value.every((item) => typeof item === 'string');
    default:
      return false;
  }
}

export function validateStrictRemoteModelConfig(payload: unknown): ProviderModelConfigItem | null {
  if (!isRecord(payload)) return null;
  if (
    payload.supportedReasoningEfforts !== undefined &&
    !Array.isArray(payload.supportedReasoningEfforts)
  ) {
    return null;
  }
  const normalized = normalizeModelConfig(payload);
  if (!normalized) return null;
  if (
    normalized.maxContextWindow <= 0 ||
    normalized.effectiveContextLimit <= 0 ||
    normalized.maxOutputTokens <= 0 ||
    normalized.effectiveContextLimit > normalized.maxContextWindow
  ) {
    return null;
  }
  try {
    validateSweetSpotConfig({
      id: normalized.modelId,
      displayName: normalized.displayName,
      provider: normalized.provider,
      dialect: normalized.dialect,
      maxContextWindow: normalized.maxContextWindow,
      effectiveContextLimit: normalized.effectiveContextLimit,
      maxOutputTokens: normalized.maxOutputTokens,
      capabilities: { tools: true, thinking: false, vision: false, promptCaching: false },
      trustDomain: normalized.trustDomain
    });
  } catch {
    return null;
  }
  return normalized;
}

export function extractStrictPreferencePatch(
  subKey: string,
  payload: unknown
): StrictPreferencePatch | null {
  if (!VALID_PREFERENCE_SUB_KEYS.has(subKey) || !isRecord(payload)) return null;
  const topKeys = Object.keys(payload);
  if (topKeys.length === 0) return null;

  if (subKey === 'general') {
    let rawGeneral: Record<string, unknown>;
    if ('generalPreferences' in payload) {
      if (topKeys.length !== 1 || !isRecord(payload.generalPreferences)) return null;
      rawGeneral = payload.generalPreferences;
    } else {
      rawGeneral = payload;
    }
    const entries = Object.entries(rawGeneral);
    if (
      entries.length === 0 ||
      !entries.every(([k, v]) => GENERAL_PREF_KEYS.has(k) && isValidGeneralPreferenceField(k, v))
    ) {
      return null;
    }
    return {
      subKey: 'general',
      generalPatch: rawGeneral as Partial<GeneralUserPreferences>
    };
  }

  if (subKey === 'permissions') {
    let rawPerm: Record<string, unknown>;
    if ('permissionPolicy' in payload) {
      if (topKeys.length !== 1 || !isRecord(payload.permissionPolicy)) return null;
      rawPerm = payload.permissionPolicy;
    } else {
      rawPerm = payload;
    }
    const entries = Object.entries(rawPerm);
    if (
      entries.length === 0 ||
      !entries.every(([k, v]) => PERMISSION_POLICY_KEYS.has(k) && isValidPermissionPolicyField(k, v))
    ) {
      return null;
    }
    return {
      subKey: 'permissions',
      permissionPatch: rawPerm as Partial<ExecutionPermissionPolicy>
    };
  }

  // subKey === 'embedding'
  let rawEmb: Record<string, unknown>;
  if ('embeddingConfig' in payload) {
    if (topKeys.length !== 1 || !isRecord(payload.embeddingConfig)) return null;
    rawEmb = payload.embeddingConfig;
  } else {
    rawEmb = payload;
  }
  const embKeys = Object.keys(rawEmb);
  if (embKeys.length === 0 || !embKeys.every((k) => EMBEDDING_CONFIG_KEYS.has(k))) return null;
  if (typeof rawEmb.mode !== 'string' || !rawEmb.mode.trim()) return null;
  for (const k of ['baseUrl', 'model', 'credentialProviderId'] as const) {
    if (k in rawEmb && (typeof rawEmb[k] !== 'string' || !rawEmb[k].trim())) return null;
  }
  if (
    'dimensions' in rawEmb &&
    (typeof rawEmb.dimensions !== 'number' || !Number.isInteger(rawEmb.dimensions) || rawEmb.dimensions < 16 || rawEmb.dimensions > 8192)
  ) return null;
  try {
    const sanitized = sanitizeEmbeddingConfigInput(rawEmb, true);
    return { subKey: 'embedding', embeddingPatch: sanitized };
  } catch {
    return null;
  }
}

/**
 * Normalizes the remote item key and strictly validates non-conversation payload structure &
 * dependencies BEFORE `applyIncomingLwwItem` advances `itemVersions`, `itemDigests`, or drains outbox.
 */
export function resolveAndValidateRemoteItemTarget(params: {
  itemKind: CloudSyncItemKind;
  rawKey: string;
  payload: unknown;
  deleted: boolean;
  runtimeSettings?: RuntimeSettingsStore;
  skillsManager?: SkillsManager;
}): NormalizedRemoteItemTarget | null {
  const { itemKind, rawKey, payload, deleted, runtimeSettings, skillsManager } = params;

  if (itemKind === 'conversation_meta') {
    const trimmed = rawKey.trim();
    return trimmed ? { normalizedItemKey: trimmed } : null;
  }
  if (itemKind === 'conversation_plan') {
    const parsedConv = parseConversationPlanItemKey(rawKey);
    return parsedConv ? { normalizedItemKey: `plan:${parsedConv}` } : null;
  }
  if (itemKind === 'conversation_state') {
    const parsedState = parseConversationStateItemKey(rawKey);
    if (!parsedState) return null;
    return {
      normalizedItemKey: parsedState.section
        ? `card:${parsedState.conversationId}:${parsedState.section}`
        : `card:${parsedState.conversationId}`
    };
  }
  if (itemKind === 'provider') {
    const accountId = safeNormalizeProviderId(rawKey);
    if (!accountId) return null;
    if (!deleted) {
      if (!isRecord(payload)) return null;
      try {
        const provider = requireProvider(payload.provider ?? 'openai-compat');
        validateCredential(payload, provider, true);
      } catch {
        return null;
      }
    }
    return { normalizedItemKey: accountId };
  }
  if (itemKind === 'memory') {
    if (!skillsManager || rawKey !== 'global') return null;
    if (!deleted) {
      const valid =
        typeof payload === 'string' || (isRecord(payload) && typeof payload.content === 'string');
      if (!valid) return null;
    }
    return { normalizedItemKey: 'global' };
  }
  if (itemKind === 'preference') {
    if (!runtimeSettings || deleted) return null;
    const subKey = rawKey.trim().toLowerCase();
    return extractStrictPreferencePatch(subKey, payload) ? { normalizedItemKey: subKey } : null;
  }
  if (itemKind === 'skill') {
    if (!skillsManager) return null;
    const slug = rawKey.trim();
    if (!slug || slug !== sanitizeSkillSlug(slug)) return null;
    if (!deleted) {
      if (
        !isRecord(payload) ||
        typeof payload.name !== 'string' ||
        !payload.name.trim() ||
        typeof payload.content !== 'string' ||
        (payload.slug !== undefined && (typeof payload.slug !== 'string' || payload.slug.trim() !== slug)) ||
        (payload.description !== undefined && typeof payload.description !== 'string') ||
        (payload.enabled !== undefined && typeof payload.enabled !== 'boolean')
      ) {
        return null;
      }
    }
    return { normalizedItemKey: slug };
  }
  if (itemKind === 'model') {
    if (!runtimeSettings) return null;
    const parsedRaw = parseScopedModelKey(rawKey);
    if (!deleted) {
      const normalizedModel = validateStrictRemoteModelConfig(payload);
      if (!normalizedModel) return null;
      const scopedKey = buildScopedModelKey({
        modelId: normalizedModel.modelId,
        providerId: normalizedModel.providerId,
        provider: normalizedModel.provider,
        dialect: normalizedModel.dialect,
        baseUrl: normalizedModel.baseUrl
      });
      if (parsedRaw) {
        if (parsedRaw.scopedKey !== scopedKey) return null;
      } else if (rawKey.trim() !== normalizedModel.modelId) {
        return null;
      }
      return {
        normalizedItemKey: scopedKey,
        normalizedModel,
        modelScope: {
          modelId: normalizedModel.modelId,
          ...(normalizedModel.providerId !== undefined ? { providerId: normalizedModel.providerId } : {}),
          provider: normalizedModel.provider,
          dialect: normalizedModel.dialect,
          ...(normalizedModel.baseUrl !== undefined ? { baseUrl: normalizedModel.baseUrl } : {})
        }
      };
    }
    if (parsedRaw) {
      if (isRecord(payload)) {
        const hasPayloadScope =
          typeof payload.providerId === 'string' ||
          typeof payload.provider === 'string' ||
          typeof payload.baseUrl === 'string';
        if (hasPayloadScope) {
          const fromPayload = buildPayloadModelScope(payload);
          if (!fromPayload || fromPayload.scopedKey !== parsedRaw.scopedKey) return null;
        } else if (
          typeof payload.modelId === 'string' &&
          payload.modelId.trim() !== parsedRaw.scopedKey &&
          payload.modelId.trim() !== parsedRaw.modelId
        ) {
          return null;
        }
      }
      return {
        normalizedItemKey: parsedRaw.scopedKey,
        modelScope: {
          modelId: parsedRaw.modelId,
          providerId: parsedRaw.accountId,
          baseUrl: parsedRaw.baseUrl
        }
      };
    }
    if (isRecord(payload)) {
      const hasPayloadScope =
        typeof payload.providerId === 'string' ||
        typeof payload.provider === 'string' ||
        typeof payload.baseUrl === 'string';
      const fromPayload = hasPayloadScope ? buildPayloadModelScope(payload) : null;
      if (fromPayload && rawKey.trim() === fromPayload.scope.modelId) {
        return { normalizedItemKey: fromPayload.scopedKey, modelScope: fromPayload.scope };
      }
    }
    return null;
  }
  return null;
}
