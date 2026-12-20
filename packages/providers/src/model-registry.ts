import {
  buildScopedModelKey,
  normalizeProviderBaseUrl,
  validateSweetSpotConfig,
  type ModelProfile,
  type ModelTrustDomain,
  type ProviderDialect,
  type ProviderFamily
} from '@fugue/protocol';
import { BUILTIN_MODEL_PROFILES } from './model-registry/builtin-profiles.js';
import { inferModelThinkingCapabilities } from './model-registry/thinking-inference.js';

export { BUILTIN_MODEL_PROFILES, inferModelThinkingCapabilities };

function trustDomainRank(domain: ModelTrustDomain | undefined): number {
  return domain === 'private_local' || domain === 'enterprise_lan' ? 2 : 1;
}

function cloneModelProfile(profile: ModelProfile): ModelProfile {
  return {
    ...profile,
    capabilities: {
      ...profile.capabilities,
      ...(profile.capabilities.supportedReasoningEfforts
        ? { supportedReasoningEfforts: [...profile.capabilities.supportedReasoningEfforts] }
        : {})
    },
    ...(profile.pricingPerMillion
      ? { pricingPerMillion: { ...profile.pricingPerMillion } }
      : {})
  };
}

export interface ScopedModelLookup {
  modelId: string;
  accountId?: string;
  providerId?: string;
  provider?: ProviderFamily;
  dialect?: ProviderDialect;
  baseUrl?: string;
}

/**
 * Central registry of model physical specifications and user-configurable
 * sweet-spot context budgets (`effectiveContextLimit`).
 *
 * Maintains composite `(accountId, baseUrl, modelId)` indexing (`P1-16`) so custom
 * endpoints with colliding model names never silently inherit official `trustDomain`
 * or clearance tiers while preserving backward-compatible `get(id)` lookup.
 */
export class ModelRegistry {
  private readonly profiles = new Map<string, ModelProfile>();
  private readonly scopedProfiles = new Map<string, ModelProfile>();
  private readonly builtinDefaults = new Map<string, ModelProfile>();

  constructor(initialProfiles: readonly ModelProfile[] = BUILTIN_MODEL_PROFILES) {
    for (const profile of initialProfiles) {
      this.builtinDefaults.set(profile.id, cloneModelProfile(profile));
      this.register(profile);
    }
  }

  get(id: string): ModelProfile | undefined {
    const profile = this.profiles.get(id);
    return profile ? cloneModelProfile(profile) : undefined;
  }

  /**
   * Resolves a model profile by composite `(accountId, baseUrl, modelId)` key (`P1-16`).
   * When an explicit `baseUrl` or `accountId === 'custom'` is specified and does NOT match
   * any registered scoped profile, returns `undefined` instead of silently inheriting an
   * official model's `trustDomain` / clearance tier.
   */
  getScoped(lookup: ScopedModelLookup): ModelProfile | undefined {
    const exactKey = buildScopedModelKey(lookup);
    const exact = this.scopedProfiles.get(exactKey);
    if (exact) {
      return cloneModelProfile(exact);
    }

    const normalizedUrl = normalizeProviderBaseUrl(lookup.baseUrl);
    const rawAccount = (lookup.accountId ?? lookup.providerId ?? '').trim().toLowerCase();

    if (normalizedUrl.length > 0) {
      return undefined;
    }

    if (rawAccount.length > 0 && rawAccount !== 'openai-compat') {
      const targetModelId = lookup.modelId.trim();
      const matches: ModelProfile[] = [];
      for (const candidate of this.scopedProfiles.values()) {
        if (candidate.id !== targetModelId) {
          continue;
        }
        const candidateKey = buildScopedModelKey({
          modelId: candidate.id,
          providerId: candidate.providerId,
          provider: candidate.provider,
          dialect: candidate.dialect,
          baseUrl: candidate.baseUrl
        });
        if (candidateKey.startsWith(`${rawAccount}::`)) {
          matches.push(candidate);
        }
      }
      if (matches.length === 0) return undefined;
      matches.sort((a, b) => trustDomainRank(a.trustDomain) - trustDomainRank(b.trustDomain));
      return cloneModelProfile(matches[0]!);
    }

    const fallback = this.profiles.get(lookup.modelId.trim());
    return fallback ? cloneModelProfile(fallback) : undefined;
  }

  has(id: string): boolean {
    return this.profiles.has(id);
  }

  hasScoped(lookup: ScopedModelLookup): boolean {
    return this.getScoped(lookup) !== undefined;
  }

  list(): ModelProfile[] {
    return Array.from(this.profiles.values(), (profile) => cloneModelProfile(profile));
  }

  listScoped(): ModelProfile[] {
    return Array.from(this.scopedProfiles.values(), (profile) => cloneModelProfile(profile));
  }

  /**
   * Lists every registered profile (unscoped + scoped) matching `modelId` so least-privilege
   * security callers can inspect all trust domains configured for that identifier.
   */
  listById(modelId: string): ModelProfile[] {
    const trimmed = modelId.trim();
    if (!trimmed) return [];
    const seenKeys = new Set<string>();
    const out: ModelProfile[] = [];
    for (const [key, profile] of this.scopedProfiles.entries()) {
      if (profile.id === trimmed && !seenKeys.has(key)) {
        seenKeys.add(key);
        out.push(cloneModelProfile(profile));
      }
    }
    const unscoped = this.profiles.get(trimmed);
    if (unscoped) {
      const k = buildScopedModelKey({
        modelId: unscoped.id,
        providerId: unscoped.providerId,
        provider: unscoped.provider,
        dialect: unscoped.dialect,
        baseUrl: unscoped.baseUrl
      });
      if (!seenKeys.has(k)) {
        out.push(cloneModelProfile(unscoped));
      }
    }
    return out;
  }

  remove(modelId: string, scope?: ScopedModelLookup): boolean {
    const trimmed = modelId.trim();
    if (!trimmed) return false;
    let removed = false;
    if (scope) {
      const exactKey = buildScopedModelKey({ ...scope, modelId: trimmed });
      if (this.scopedProfiles.delete(exactKey)) {
        removed = true;
      } else {
        const normUrl = normalizeProviderBaseUrl(scope.baseUrl);
        const exactAccount = exactKey.slice(0, exactKey.indexOf('::'));
        for (const [key, entry] of [...this.scopedProfiles.entries()]) {
          if (entry.id !== trimmed) continue;
          if (scope.provider && entry.provider !== scope.provider) continue;
          const entryAccount = key.slice(0, key.indexOf('::'));
          if (entryAccount !== exactAccount) continue;
          if (normalizeProviderBaseUrl(entry.baseUrl) !== normUrl) continue;
          this.scopedProfiles.delete(key);
          removed = true;
        }
      }
    } else {
      for (const [key, entry] of [...this.scopedProfiles.entries()]) {
        if (entry.id === trimmed) {
          this.scopedProfiles.delete(key);
          removed = true;
        }
      }
    }

    const builtin = this.builtinDefaults.get(trimmed);
    if (builtin) {
      const builtinKey = buildScopedModelKey({
        modelId: builtin.id,
        providerId: builtin.providerId,
        provider: builtin.provider,
        dialect: builtin.dialect,
        baseUrl: builtin.baseUrl
      });
      if (!this.scopedProfiles.has(builtinKey)) {
        this.scopedProfiles.set(builtinKey, cloneModelProfile(builtin));
      }
    }

    const remaining = [...this.scopedProfiles.values()].filter((p) => p.id === trimmed);
    if (remaining.length > 0) {
      this.syncUnscopedProfileForId(trimmed);
    } else if (this.profiles.delete(trimmed)) {
      removed = true;
    }
    return removed;
  }

  private syncUnscopedProfileForId(modelId: string, fallback?: ModelProfile): void {
    const sameId = [...this.scopedProfiles.values()].filter((p) => p.id === modelId);
    if (sameId.length > 0) {
      sameId.sort((a, b) => trustDomainRank(a.trustDomain) - trustDomainRank(b.trustDomain));
      this.profiles.set(modelId, sameId[0]!);
    } else if (fallback) {
      this.profiles.set(modelId, fallback);
    }
  }

  register(profile: ModelProfile): ModelProfile {
    if (!profile.id || profile.id.trim().length === 0) {
      throw new Error('ModelProfile.id must be a non-empty string');
    }
    validateSweetSpotConfig(profile);
    const stored = cloneModelProfile(profile);
    const scopedKey = buildScopedModelKey({
      modelId: stored.id,
      providerId: stored.providerId,
      provider: stored.provider,
      dialect: stored.dialect,
      baseUrl: stored.baseUrl
    });
    this.scopedProfiles.set(scopedKey, stored);
    this.syncUnscopedProfileForId(stored.id, stored);
    return cloneModelProfile(stored);
  }

  /**
   * Registers a profile under its composite `(accountId, baseUrl, modelId)` key without
   * overwriting an existing differently-scoped profile that happens to share the same `id`.
   */
  registerScoped(profile: ModelProfile): ModelProfile {
    if (!profile.id || profile.id.trim().length === 0) {
      throw new Error('ModelProfile.id must be a non-empty string');
    }
    validateSweetSpotConfig(profile);
    const stored = cloneModelProfile(profile);
    const scopedKey = buildScopedModelKey({
      modelId: stored.id,
      providerId: stored.providerId,
      provider: stored.provider,
      dialect: stored.dialect,
      baseUrl: stored.baseUrl
    });
    this.scopedProfiles.set(scopedKey, stored);
    this.syncUnscopedProfileForId(stored.id, stored);
    return cloneModelProfile(stored);
  }

  setEffectiveContextLimit(id: string, limit: number): ModelProfile {
    const existing = this.profiles.get(id);
    if (!existing) {
      throw new Error(`Unknown model profile: ${id}`);
    }
    const updated: ModelProfile = {
      ...cloneModelProfile(existing),
      effectiveContextLimit: limit
    };
    validateSweetSpotConfig(updated);
    this.profiles.set(id, updated);
    const scopedKey = buildScopedModelKey({
      modelId: updated.id,
      providerId: updated.providerId,
      provider: updated.provider,
      dialect: updated.dialect,
      baseUrl: updated.baseUrl
    });
    this.scopedProfiles.set(scopedKey, updated);
    return cloneModelProfile(updated);
  }

  setScopedEffectiveContextLimit(lookup: ScopedModelLookup, limit: number): ModelProfile {
    const existing = this.getScoped(lookup);
    if (!existing) {
      throw new Error(`Unknown scoped model profile: ${buildScopedModelKey(lookup)}`);
    }
    const updated: ModelProfile = {
      ...cloneModelProfile(existing),
      effectiveContextLimit: limit
    };
    validateSweetSpotConfig(updated);
    const scopedKey = buildScopedModelKey({
      modelId: updated.id,
      providerId: updated.providerId,
      provider: updated.provider,
      dialect: updated.dialect,
      baseUrl: updated.baseUrl
    });
    this.scopedProfiles.set(scopedKey, updated);
    const legacy = this.profiles.get(updated.id);
    if (
      legacy &&
      buildScopedModelKey({
        modelId: legacy.id,
        providerId: legacy.providerId,
        provider: legacy.provider,
        dialect: legacy.dialect,
        baseUrl: legacy.baseUrl
      }) === scopedKey
    ) {
      this.profiles.set(updated.id, updated);
    }
    return cloneModelProfile(updated);
  }
}
