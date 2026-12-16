import {
  ALL_REASONING_EFFORTS,
  buildScopedModelKey,
  DEFAULT_REASONING_EFFORTS,
  normalizeProviderBaseUrl,
  resolveModelThinkingSupport,
  validateSweetSpotConfig,
  type ExplicitReasoningEffort,
  type ModelProfile,
  type ProviderDialect,
  type ProviderFamily,
  type ThinkingSupportMode
} from '@fugue/protocol';

/**
 * Curated built-in specifications for mainstream international and domestic models.
 * Each profile sets a conservative default sweet-spot `effectiveContextLimit`
 * strictly within physical `maxContextWindow` bounds.
 */
export const BUILTIN_MODEL_PROFILES: readonly ModelProfile[] = [
  // OpenAI
  {
    id: 'gpt-4.1',
    displayName: 'OpenAI GPT-4.1',
    provider: 'openai-compat',
    providerId: 'openai',
    dialect: 'openai-standard',
    baseUrl: 'https://api.openai.com/v1',
    maxContextWindow: 1_047_576,
    effectiveContextLimit: 512_000,
    maxOutputTokens: 32_768,
    capabilities: {
      tools: true,
      thinking: false,
      vision: true,
      promptCaching: true,
      thinkingSupport: 'none'
    },
    pricingPerMillion: {
      input: 2.0,
      cacheRead: 0.5,
      output: 8.0
    },
    trustDomain: 'public_cloud'
  },
  {
    id: 'gpt-4o',
    displayName: 'OpenAI GPT-4o',
    provider: 'openai-compat',
    dialect: 'openai-standard',
    baseUrl: 'https://api.openai.com/v1',
    maxContextWindow: 128_000,
    effectiveContextLimit: 128_000,
    maxOutputTokens: 16_384,
    capabilities: {
      tools: true,
      thinking: false,
      vision: true,
      promptCaching: true,
      thinkingSupport: 'none'
    },
    pricingPerMillion: {
      input: 2.5,
      cacheRead: 1.25,
      output: 10.0
    },
    trustDomain: 'public_cloud'
  },
  {
    id: 'o3',
    displayName: 'OpenAI o3',
    provider: 'openai-compat',
    dialect: 'openai-standard',
    baseUrl: 'https://api.openai.com/v1',
    maxContextWindow: 200_000,
    effectiveContextLimit: 160_000,
    maxOutputTokens: 100_000,
    capabilities: {
      tools: true,
      thinking: true,
      vision: true,
      promptCaching: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high']
    },
    pricingPerMillion: {
      input: 2.0,
      cacheRead: 0.5,
      output: 8.0
    },
    trustDomain: 'public_cloud'
  },

  // DeepSeek
  {
    id: 'deepseek-flash',
    displayName: 'DeepSeek-V4.1-Flash',
    provider: 'openai-compat',
    providerId: 'deepseek',
    dialect: 'deepseek-reasoning',
    baseUrl: 'https://api.deepseek.com/v1',
    maxContextWindow: 1_048_576,
    effectiveContextLimit: 512_000,
    maxOutputTokens: 393_216,
    capabilities: {
      tools: true,
      thinking: true,
      vision: false,
      promptCaching: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['none', 'low', 'high', 'max'],
      defaultReasoningEffort: 'high'
    },
    trustDomain: 'public_cloud'
  },
  {
    id: 'deepseek-v4-pro',
    displayName: 'DeepSeek-V4-Pro',
    provider: 'openai-compat',
    providerId: 'deepseek',
    dialect: 'deepseek-reasoning',
    baseUrl: 'https://api.deepseek.com/v1',
    maxContextWindow: 1_048_576,
    effectiveContextLimit: 512_000,
    maxOutputTokens: 393_216,
    capabilities: {
      tools: true,
      thinking: true,
      vision: false,
      promptCaching: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['none', 'low', 'high', 'max'],
      defaultReasoningEffort: 'high'
    },
    trustDomain: 'public_cloud'
  },
  {
    id: 'deepseek-chat',
    displayName: 'DeepSeek Chat',
    provider: 'openai-compat',
    dialect: 'deepseek-reasoning',
    baseUrl: 'https://api.deepseek.com/v1',
    maxContextWindow: 128_000,
    effectiveContextLimit: 128_000,
    maxOutputTokens: 8_192,
    capabilities: {
      tools: true,
      thinking: false,
      vision: false,
      promptCaching: true,
      thinkingSupport: 'none'
    },
    pricingPerMillion: {
      input: 0.27,
      cacheRead: 0.07,
      output: 1.1
    },
    trustDomain: 'public_cloud'
  },
  {
    id: 'deepseek-reasoner',
    displayName: 'DeepSeek Reasoner',
    provider: 'openai-compat',
    dialect: 'deepseek-reasoning',
    baseUrl: 'https://api.deepseek.com/v1',
    maxContextWindow: 128_000,
    effectiveContextLimit: 128_000,
    maxOutputTokens: 16_384,
    capabilities: {
      tools: true,
      thinking: true,
      vision: false,
      promptCaching: true,
      thinkingSupport: 'always_on'
    },
    pricingPerMillion: {
      input: 0.55,
      cacheRead: 0.14,
      output: 2.19
    },
    trustDomain: 'public_cloud'
  },

  // Qwen (Alibaba DashScope OpenAI-compatible)
  {
    id: 'qwen3-coder-plus',
    displayName: 'Qwen3 Coder Plus',
    provider: 'openai-compat',
    dialect: 'qwen-compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    maxContextWindow: 1_000_000,
    effectiveContextLimit: 512_000,
    maxOutputTokens: 65_536,
    capabilities: {
      tools: true,
      thinking: true,
      vision: false,
      promptCaching: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high']
    },
    pricingPerMillion: {
      input: 0.5,
      cacheRead: 0.1,
      output: 2.0
    },
    trustDomain: 'public_cloud'
  },
  {
    id: 'qwen-max',
    displayName: 'Qwen Max',
    provider: 'openai-compat',
    dialect: 'qwen-compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    maxContextWindow: 131_072,
    effectiveContextLimit: 128_000,
    maxOutputTokens: 8_192,
    capabilities: {
      tools: true,
      thinking: false,
      vision: false,
      promptCaching: true,
      thinkingSupport: 'none'
    },
    pricingPerMillion: {
      input: 0.35,
      cacheRead: 0.09,
      output: 1.4
    },
    trustDomain: 'public_cloud'
  },

  // GLM (Zhipu AI)
  {
    id: 'glm-4.5',
    displayName: 'GLM-4.5',
    provider: 'openai-compat',
    dialect: 'glm-compatible',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    maxContextWindow: 128_000,
    effectiveContextLimit: 128_000,
    maxOutputTokens: 16_384,
    capabilities: {
      tools: true,
      thinking: true,
      vision: false,
      promptCaching: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high']
    },
    pricingPerMillion: {
      input: 0.6,
      cacheRead: 0.15,
      output: 2.2
    },
    trustDomain: 'public_cloud'
  },

  // MiniMax
  {
    id: 'MiniMax-M1',
    displayName: 'MiniMax M1',
    provider: 'openai-compat',
    dialect: 'minimax-compatible',
    baseUrl: 'https://api.minimax.chat/v1',
    maxContextWindow: 1_000_000,
    effectiveContextLimit: 512_000,
    maxOutputTokens: 40_000,
    capabilities: {
      tools: true,
      thinking: true,
      vision: false,
      promptCaching: true,
      thinkingSupport: 'always_on'
    },
    pricingPerMillion: {
      input: 0.4,
      cacheRead: 0.1,
      output: 2.2
    },
    trustDomain: 'public_cloud'
  },

  // Anthropic
  {
    id: 'claude-sonnet-4-5',
    displayName: 'Claude Sonnet 4.5',
    provider: 'anthropic',
    dialect: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com/v1',
    maxContextWindow: 200_000,
    effectiveContextLimit: 200_000,
    maxOutputTokens: 64_000,
    capabilities: {
      tools: true,
      thinking: true,
      vision: true,
      promptCaching: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'max']
    },
    pricingPerMillion: {
      input: 3.0,
      cacheRead: 0.3,
      cacheWrite: 3.75,
      output: 15.0
    },
    trustDomain: 'public_cloud'
  },
  {
    id: 'claude-opus-4-1',
    displayName: 'Claude Opus 4.1',
    provider: 'anthropic',
    dialect: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com/v1',
    maxContextWindow: 200_000,
    effectiveContextLimit: 200_000,
    maxOutputTokens: 32_000,
    capabilities: {
      tools: true,
      thinking: true,
      vision: true,
      promptCaching: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'max']
    },
    pricingPerMillion: {
      input: 15.0,
      cacheRead: 1.5,
      cacheWrite: 18.75,
      output: 75.0
    },
    trustDomain: 'public_cloud'
  },

  // Google Gemini
  {
    id: 'gemini-2.5-pro',
    displayName: 'Gemini 2.5 Pro',
    provider: 'gemini',
    providerId: 'gemini',
    dialect: 'gemini-native',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    maxContextWindow: 1_048_576,
    effectiveContextLimit: 512_000,
    maxOutputTokens: 65_536,
    capabilities: {
      tools: true,
      thinking: true,
      vision: true,
      promptCaching: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high']
    },
    pricingPerMillion: {
      input: 1.25,
      cacheRead: 0.31,
      output: 10.0
    },
    trustDomain: 'public_cloud'
  },
  {
    id: 'gemini-2.5-flash',
    displayName: 'Gemini 2.5 Flash',
    provider: 'gemini',
    providerId: 'gemini',
    dialect: 'gemini-native',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    maxContextWindow: 1_048_576,
    effectiveContextLimit: 512_000,
    maxOutputTokens: 65_536,
    capabilities: {
      tools: true,
      thinking: true,
      vision: true,
      promptCaching: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['none', 'low', 'medium', 'high']
    },
    pricingPerMillion: {
      input: 0.3,
      cacheRead: 0.075,
      output: 2.5
    },
    trustDomain: 'public_cloud'
  }
];

/**
 * Infers honest thinking capability metadata for a model ID when the upstream `/models`
 * endpoint does not publish a reasoning-tier schema. Built-in profiles take exact precedence;
 * unknown models default to `'none'` and can be explicitly overridden by the user.
 */
export function inferModelThinkingCapabilities(
  modelId: string,
  provider: ProviderFamily,
  _dialect?: ProviderDialect
): {
  thinking: boolean;
  thinkingSupport: ThinkingSupportMode;
  supportedReasoningEfforts?: ExplicitReasoningEffort[];
  defaultReasoningEffort?: ExplicitReasoningEffort;
} {
  const trimmed = modelId.trim();
  const preset = BUILTIN_MODEL_PROFILES.find((p) => p.id === trimmed);
  if (preset) {
    const resolved = resolveModelThinkingSupport(preset.capabilities);
    return {
      thinking: resolved.mode !== 'none',
      thinkingSupport: resolved.mode,
      ...(resolved.mode === 'effort_levels'
        ? { supportedReasoningEfforts: [...resolved.efforts] }
        : {}),
      ...(resolved.defaultEffort !== undefined
        ? { defaultReasoningEffort: resolved.defaultEffort }
        : {})
    };
  }

  const normalized = trimmed.toLowerCase();

  // Always-on fixed reasoning models (never accept effort tier params)
  if (
    /(?:^|\/)(?:deepseek-reasoner|deepseek-r1|qwq|minimax-m[12])(?:[-._:]|$)/.test(normalized) ||
    /(?:^|[-/_])reasoner(?:$|[-._])/.test(normalized) ||
    /(?:^|\/)kimi-k2-thinking(?:[-._]|$)/.test(normalized)
  ) {
    return {
      thinking: true,
      thinkingSupport: 'always_on'
    };
  }

  // Anthropic Claude family (fallback when /v1/models omits capabilities.effort)
  if (provider === 'anthropic' || /(?:^|\/)claude/.test(normalized)) {
    if (
      /claude-(?:(?:opus|sonnet|haiku|fable|mythos)-)?(?:5|6|4[.-][6789])/.test(normalized)
    ) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max']
      };
    }
    if (/claude-(?:3[.-]7|4|sonnet-4|opus-4|haiku-4)/.test(normalized)) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: [...ALL_REASONING_EFFORTS]
      };
    }
    return { thinking: false, thinkingSupport: 'none' };
  }

  // Google Gemini family (aligned with official 2026 thinking_level table)
  if (provider === 'gemini' || /(?:^|\/)gemini/.test(normalized)) {
    if (/gemini-4-(?:neon|hydrogen)/.test(normalized)) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
        defaultReasoningEffort: 'high'
      };
    }
    if (/gemini-4(?:[-._]|$)/.test(normalized)) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high'],
        defaultReasoningEffort: 'medium'
      };
    }
    if (/gemini-3[.-]1-flash-lite-image/.test(normalized)) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['minimal', 'high'],
        defaultReasoningEffort: 'minimal'
      };
    }
    if (
      /gemini-(?:3[.-]6-flash|3[.-]5-flash-lite|3[.-]1-flash-lite|3-flash|robotics-er)/.test(
        normalized
      )
    ) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['minimal', 'low', 'medium', 'high']
      };
    }
    if (/gemini-3-pro/.test(normalized)) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'high'],
        defaultReasoningEffort: 'high'
      };
    }
    if (/gemini-2[.-]5-flash(?:-lite)?(?:[-._]|$)/.test(normalized)) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['none', 'low', 'medium', 'high']
      };
    }
    if (/gemini-(?:2\.5|3|2\.0-flash-thinking)/.test(normalized)) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: [...DEFAULT_REASONING_EFFORTS]
      };
    }
    return { thinking: false, thinkingSupport: 'none' };
  }

  // DeepSeek V4 / Flash reasoning models (fallback when proxy omits /models effort metadata)
  if (/(?:^|\/)deepseek-(?:flash|v4)(?:[-._]|$)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['none', 'low', 'high', 'max'],
      defaultReasoningEffort: 'high'
    };
  }

  // OpenAI GPT-6 / Codex / GPT-5 / o-series reasoning models
  if (/(?:^|\/)gpt-6/.test(normalized) || /codex/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max']
    };
  }
  if (/(?:^|\/)gpt-5(?:[-._]|$)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['minimal', 'low', 'medium', 'high'],
      defaultReasoningEffort: 'medium'
    };
  }
  if (/(?:^|\/)(?:o1|o3|o4)(?:[-._]|$)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: [...DEFAULT_REASONING_EFFORTS]
    };
  }

  // xAI Grok reasoning models
  if (/(?:^|\/)grok-4(?:[-._]|$)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh']
    };
  }
  if (/(?:^|\/)grok-3-mini(?:[-._]|$)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'high']
    };
  }

  // Alibaba Qwen reasoning models
  if (/(?:^|\/)qwen3(?:[-._]|$)/.test(normalized) && !/instruct/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: [...DEFAULT_REASONING_EFFORTS]
    };
  }

  // Zhipu GLM reasoning models
  if (/(?:^|\/)glm-5(?:[-._]|$)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'high', 'max'],
      defaultReasoningEffort: 'max'
    };
  }
  if (/(?:^|\/)glm-(?:4\.5|4\.6|4\.7|z1)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: [...DEFAULT_REASONING_EFFORTS]
    };
  }

  // Moonshot Kimi reasoning models
  if (/(?:^|\/)kimi-k3(?:[-._]|$)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'high', 'max'],
      defaultReasoningEffort: 'max'
    };
  }

  if (/(?:^|[-/_])thinking(?:$|[-._])/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'always_on'
    };
  }

  return { thinking: false, thinkingSupport: 'none' };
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

  constructor(initialProfiles: readonly ModelProfile[] = BUILTIN_MODEL_PROFILES) {
    for (const profile of initialProfiles) {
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

    // If caller specified a concrete endpoint URL, require exact URL match to prevent trust-tier spoofing.
    if (normalizedUrl.length > 0) {
      return undefined;
    }

    // If caller specified an explicit account without URL, match only profiles belonging to that account.
    if (rawAccount.length > 0 && rawAccount !== 'openai-compat') {
      const targetModelId = lookup.modelId.trim();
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
          return cloneModelProfile(candidate);
        }
      }
      return undefined;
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
    this.profiles.set(stored.id, stored);
    this.scopedProfiles.set(scopedKey, stored);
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
    if (!this.profiles.has(stored.id)) {
      this.profiles.set(stored.id, stored);
    }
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
