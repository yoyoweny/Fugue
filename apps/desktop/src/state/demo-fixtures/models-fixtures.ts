import type {
  BridgeStatusSummary,
  ModelProfile,
  ProviderCredentialStatus,
  ProviderModelConfigItem
} from '@fugue/protocol';

export function createDemoModelFixtures(): {
  models: ModelProfile[];
  configuredModels: ProviderModelConfigItem[];
  providerCredentials: ProviderCredentialStatus[];
  bridgeStatuses: BridgeStatusSummary[];
} {
  const models: ModelProfile[] = [
    {
      id: 'claude-sonnet-4-5',
      displayName: 'Anthropic Claude Sonnet 4.5',
      provider: 'anthropic',
      dialect: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com/v1',
      maxContextWindow: 200_000,
      effectiveContextLimit: 180_000,
      maxOutputTokens: 16_384,
      capabilities: {
        tools: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'max']
      },
      pricingPerMillion: { input: 3.0, cacheRead: 0.3, cacheWrite: 3.75, output: 15.0 },
      trustDomain: 'public_cloud'
    },
    {
      id: 'gpt-4.1',
      displayName: 'OpenAI GPT-4.1',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      baseUrl: 'https://api.openai.com/v1',
      maxContextWindow: 1_047_576,
      effectiveContextLimit: 256_000,
      maxOutputTokens: 32_768,
      capabilities: {
        tools: true,
        thinking: false,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'none'
      },
      pricingPerMillion: { input: 2.0, cacheRead: 0.5, output: 8.0 },
      trustDomain: 'public_cloud'
    },
    {
      id: 'o3',
      displayName: 'OpenAI o3 (Codex Bridge)',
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
      pricingPerMillion: { input: 2.0, cacheRead: 0.5, output: 8.0 },
      trustDomain: 'external_bridge'
    },
    {
      id: 'gemini-2.5-pro',
      displayName: 'Google Gemini 2.5 Pro',
      provider: 'gemini',
      dialect: 'gemini-native',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      maxContextWindow: 1_048_576,
      effectiveContextLimit: 320_000,
      maxOutputTokens: 65_536,
      capabilities: {
        tools: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      },
      pricingPerMillion: { input: 1.25, cacheRead: 0.31, output: 10.0 },
      trustDomain: 'public_cloud'
    },
    {
      id: 'deepseek-reasoner',
      displayName: 'DeepSeek Reasoner (R1)',
      provider: 'openai-compat',
      dialect: 'deepseek-reasoning',
      baseUrl: 'https://api.deepseek.com/v1',
      maxContextWindow: 128_000,
      effectiveContextLimit: 104_000,
      maxOutputTokens: 16_384,
      capabilities: {
        tools: true,
        thinking: true,
        vision: false,
        promptCaching: true,
        thinkingSupport: 'always_on'
      },
      pricingPerMillion: { input: 0.55, cacheRead: 0.14, output: 2.19 },
      trustDomain: 'public_cloud'
    },
    {
      id: 'qwen3-coder-plus',
      displayName: 'Qwen3 Coder Plus (Enterprise LAN)',
      provider: 'openai-compat',
      dialect: 'qwen-compatible',
      baseUrl: 'https://llm.enterprise.internal/v1',
      maxContextWindow: 262_144,
      effectiveContextLimit: 192_000,
      maxOutputTokens: 16_384,
      capabilities: {
        tools: true,
        thinking: true,
        vision: false,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      },
      pricingPerMillion: { input: 0.4, cacheRead: 0.1, output: 1.2 },
      trustDomain: 'enterprise_lan'
    },
    {
      id: 'local-qwen3-32b',
      displayName: 'Local Qwen3-32B (On-Device)',
      provider: 'openai-compat',
      dialect: 'qwen-compatible',
      baseUrl: 'http://127.0.0.1:11434/v1',
      maxContextWindow: 131_072,
      effectiveContextLimit: 64_000,
      maxOutputTokens: 8_192,
      capabilities: {
        tools: true,
        thinking: true,
        vision: false,
        promptCaching: false,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      },
      trustDomain: 'private_local'
    }
  ];

  const providerCredentials: ProviderCredentialStatus[] = [
    {
      provider: 'openai-compat',
      configured: true,
      source: 'env',
      maskedHint: '****9a4f',
      baseUrl: 'https://api.openai.com/v1'
    },
    {
      provider: 'anthropic',
      configured: true,
      source: 'vault',
      maskedHint: '****3c1e'
    },
    {
      provider: 'gemini',
      configured: false,
      source: 'none'
    }
  ];

  const configuredModels: ProviderModelConfigItem[] = models.map((model) => ({
    modelId: model.id,
    displayName: model.displayName,
    provider: model.provider,
    dialect: model.dialect,
    enabled:
      model.id === 'claude-sonnet-4-5' ||
      model.id === 'gpt-4.1' ||
      model.id === 'deepseek-reasoner' ||
      model.id === 'o3',
    maxContextWindow: model.maxContextWindow,
    effectiveContextLimit: model.effectiveContextLimit,
    maxOutputTokens: model.maxOutputTokens,
    trustDomain: model.trustDomain ?? 'public_cloud',
    ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}),
    ...(model.capabilities.thinkingSupport !== undefined
      ? { thinkingSupport: model.capabilities.thinkingSupport }
      : {}),
    ...(model.capabilities.supportedReasoningEfforts !== undefined
      ? { supportedReasoningEfforts: [...model.capabilities.supportedReasoningEfforts] }
      : {})
  }));

  const bridgeStatuses: BridgeStatusSummary[] = [
    {
      engineType: 'bridge:codex',
      enabled: false,
      available: false,
      model: 'gpt-6.3-astra',
      reasoningEffort: 'default',
      quotaExhausted: false,
      detail: 'Disabled by default (strict opt-in — zero unsolicited local probing).'
    },
    {
      engineType: 'bridge:opencode',
      enabled: false,
      available: false,
      model: 'gpt-4.1',
      quotaExhausted: false,
      detail: 'Disabled by default (strict opt-in — zero unsolicited local probing).'
    }
  ];

  return { models, configuredModels, providerCredentials, bridgeStatuses };
}
