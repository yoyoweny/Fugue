import {
  buildScopedModelKey,
  normalizeExecutionPermissionMode,
  type CloudSyncItemKind,
  type EmbeddingProviderConfig,
  type ExecutionPermissionPolicy,
  type GeneralUserPreferences,
  type ProviderModelConfigItem
} from '@fugue/protocol';
import { sanitizeEmbeddingConfigInput } from '../runtime-config/mcp-sanitizer.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import { sanitizeSkillSlug, type SkillsManager } from '../skills-manager.js';
import { requireProvider, validateCredential } from '../vault/validators.js';
import {
  buildPayloadModelScope,
  parseScopedModelKey,
  safeNormalizeProviderId,
  validateStrictRemoteModelConfig,
  type ResolvedModelDeletionScope
} from './delta-model-validation.js';
import {
  parseConversationPlanItemKey,
  parseConversationStateItemKey
} from './delta-state-plan.js';
import { isRecord } from './types.js';

export { validateStrictRemoteModelConfig, type ResolvedModelDeletionScope };

export type PreferenceSubKey = 'general' | 'permissions' | 'embedding';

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
      let resolvedScope: ResolvedModelDeletionScope = {
        modelId: parsedRaw.modelId,
        providerId: parsedRaw.accountId,
        ...(parsedRaw.baseUrl ? { baseUrl: parsedRaw.baseUrl } : {})
      };
      if (isRecord(payload)) {
        if (payload.modelId !== undefined && typeof payload.modelId !== 'string') return null;
        const hasPayloadScope =
          payload.providerId !== undefined ||
          payload.provider !== undefined ||
          payload.dialect !== undefined ||
          payload.baseUrl !== undefined;
        if (hasPayloadScope) {
          const fromPayload = buildPayloadModelScope({
            ...payload,
            ...(payload.modelId === undefined ? { modelId: parsedRaw.modelId } : {})
          });
          if (!fromPayload || fromPayload.scopedKey !== parsedRaw.scopedKey) return null;
          resolvedScope = fromPayload.scope;
        } else if (
          typeof payload.modelId === 'string' &&
          payload.modelId.trim() !== parsedRaw.scopedKey &&
          payload.modelId.trim() !== parsedRaw.modelId
        ) {
          return null;
        }
      } else if (payload !== null && payload !== undefined) {
        return null;
      }
      return {
        normalizedItemKey: parsedRaw.scopedKey,
        modelScope: resolvedScope
      };
    }
    if (isRecord(payload)) {
      if (payload.modelId !== undefined && typeof payload.modelId !== 'string') return null;
      const hasPayloadScope =
        payload.providerId !== undefined ||
        payload.provider !== undefined ||
        payload.dialect !== undefined ||
        payload.baseUrl !== undefined;
      const fromPayload = hasPayloadScope ? buildPayloadModelScope(payload) : null;
      if (fromPayload && rawKey.trim() === fromPayload.scope.modelId) {
        return { normalizedItemKey: fromPayload.scopedKey, modelScope: fromPayload.scope };
      }
    }
    return null;
  }
  return null;
}
