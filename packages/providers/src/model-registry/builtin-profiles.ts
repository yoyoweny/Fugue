import type { ModelProfile } from '@fugue/protocol';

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
