import {
  buildScopedModelKey,
  type CloudSyncItemKind,
  type EmbeddingProviderConfig,
  type ExecutionPermissionPolicy,
  type GeneralUserPreferences,
  type ProviderDialect,
  type ProviderFamily
} from '@fugue/protocol';
import { normalizeProviderId } from '../provider-vault.js';
import type { ConfiguredModelLookupScope, RuntimeSettingsStore } from '../runtime-config.js';
import type { SkillsManager } from '../skills-manager.js';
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
  modelScope?: ResolvedModelDeletionScope;
}

export interface StrictPreferencePatch {
  subKey: PreferenceSubKey;
  generalPatch?: Partial<GeneralUserPreferences>;
  permissionPatch?: Partial<ExecutionPermissionPolicy>;
  embeddingPatch?: EmbeddingProviderConfig;
}

const VALID_PREFERENCE_SUB_KEYS = new Set<string>(['general', 'permissions', 'embedding']);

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

export function extractStrictPreferencePatch(
  subKey: string,
  payload: unknown
): StrictPreferencePatch | null {
  if (!VALID_PREFERENCE_SUB_KEYS.has(subKey) || !isRecord(payload)) return null;
  if (subKey === 'general') {
    if ('permissionPolicy' in payload || 'embeddingConfig' in payload) return null;
    if ('generalPreferences' in payload) {
      if (!isRecord(payload.generalPreferences)) return null;
      return {
        subKey: 'general',
        generalPatch: payload.generalPreferences as Partial<GeneralUserPreferences>
      };
    }
    return { subKey: 'general', generalPatch: payload as Partial<GeneralUserPreferences> };
  }
  if (subKey === 'permissions') {
    if ('generalPreferences' in payload || 'embeddingConfig' in payload) return null;
    if ('permissionPolicy' in payload) {
      if (!isRecord(payload.permissionPolicy)) return null;
      return {
        subKey: 'permissions',
        permissionPatch: payload.permissionPolicy as Partial<ExecutionPermissionPolicy>
      };
    }
    return { subKey: 'permissions', permissionPatch: payload as Partial<ExecutionPermissionPolicy> };
  }
  // subKey === 'embedding'
  if ('generalPreferences' in payload || 'permissionPolicy' in payload) return null;
  const rawEmb = 'embeddingConfig' in payload ? payload.embeddingConfig : payload;
  if (!isRecord(rawEmb) || typeof rawEmb.mode !== 'string' || !rawEmb.mode.trim()) return null;
  return {
    subKey: 'embedding',
    embeddingPatch: rawEmb as unknown as EmbeddingProviderConfig
  };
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
    const accountId = normalizeProviderId(rawKey);
    if (!accountId) return null;
    if (!deleted && (!isRecord(payload) || typeof payload.apiKey !== 'string' || !payload.apiKey.trim())) {
      return null;
    }
    return { normalizedItemKey: accountId };
  }
  if (itemKind === 'memory') {
    if (!skillsManager) return null;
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
    if (!slug) return null;
    if (!deleted) {
      if (
        !isRecord(payload) ||
        typeof payload.name !== 'string' ||
        !payload.name.trim() ||
        typeof payload.content !== 'string'
      ) {
        return null;
      }
      if (payload.slug !== undefined && (typeof payload.slug !== 'string' || payload.slug.trim() !== slug)) {
        return null;
      }
    }
    return { normalizedItemKey: slug };
  }
  if (itemKind === 'model') {
    if (!runtimeSettings) return null;
    const parsedRaw = parseScopedModelKey(rawKey);
    if (!deleted) {
      if (!isRecord(payload)) return null;
      const fromPayload = buildPayloadModelScope(payload);
      if (!fromPayload) return null;
      if (parsedRaw) {
        if (parsedRaw.scopedKey !== fromPayload.scopedKey) return null;
      } else if (rawKey.trim() !== fromPayload.scope.modelId) {
        return null;
      }
      return { normalizedItemKey: fromPayload.scopedKey, modelScope: fromPayload.scope };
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
