import {
  inferProviderAccountId,
  type AcpAgentDescriptor,
  type BridgeStatusSummary,
  type CloudConnectionStatus,
  type ModelTrustDomain,
  type ProviderCredentialStatus,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderFetchedModelItem
} from '@fugue/protocol';

export function defaultProviderCredentials(): ProviderCredentialStatus[] {
  return [
    { provider: 'openai-compat', configured: false, source: 'none' },
    { provider: 'anthropic', configured: false, source: 'none' },
    { provider: 'gemini', configured: false, source: 'none' }
  ];
}

export function defaultProviderAccounts(): ProviderCredentialStatus[] {
  return [
    { provider: 'openai-compat', providerId: 'openai', configured: false, source: 'none' },
    { provider: 'openai-compat', providerId: 'deepseek', configured: false, source: 'none' },
    { provider: 'anthropic', providerId: 'anthropic', configured: false, source: 'none' },
    { provider: 'gemini', providerId: 'gemini', configured: false, source: 'none' },
    { provider: 'openai-compat', providerId: 'custom', configured: false, source: 'none' }
  ];
}

export function deriveAccountsFromFamilyCredentials(
  credentials: readonly ProviderCredentialStatus[]
): ProviderCredentialStatus[] {
  const canonical = defaultProviderAccounts();
  return canonical.map((slot) => {
    const direct = credentials.find((c) => c.providerId === slot.providerId);
    if (direct) {
      return { ...direct, provider: slot.provider, providerId: slot.providerId };
    }
    const familyMatch = credentials.find(
      (c) =>
        c.provider === slot.provider &&
        c.configured &&
        inferProviderAccountId({
          provider: c.provider,
          providerId: c.providerId,
          baseUrl: c.baseUrl
        }) === slot.providerId
    );
    if (familyMatch) {
      return { ...familyMatch, provider: slot.provider, providerId: slot.providerId };
    }
    return slot;
  });
}

export function defaultDisabledBridgeStatuses(): BridgeStatusSummary[] {
  return [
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
}

export function defaultAcpAgentDescriptors(): AcpAgentDescriptor[] {
  const defaultCaps = {
    supportsInteractiveApproval: true,
    supportsSessionHistory: true,
    supportsMidRunModelSwitch: true,
    supportsTokenUsage: true
  };
  return [
    {
      engineType: 'acp:claude-code',
      presetId: 'claude-code',
      id: 'claude-code',
      displayName: 'Claude Code',
      description: 'Reuse your local Anthropic Claude Code subscription and native tools.',
      enabled: false,
      available: false,
      command: 'claude',
      args: ['--acp'],
      defaultModel: 'claude-sonnet-4-5',
      installState: 'not_installed',
      installable: true,
      updateAvailable: false,
      registryMirror: 'official',
      capabilities: { ...defaultCaps }
    },
    {
      engineType: 'acp:codex',
      presetId: 'codex',
      id: 'codex',
      displayName: 'Codex',
      description: 'Reuse your local OpenAI ChatGPT / Codex subscription and workspace tools.',
      enabled: false,
      available: false,
      command: 'codex',
      args: ['--acp'],
      defaultModel: 'gpt-5.3-codex',
      installState: 'not_installed',
      installable: true,
      updateAvailable: false,
      registryMirror: 'official',
      capabilities: { ...defaultCaps }
    },
    {
      engineType: 'acp:gemini',
      presetId: 'gemini',
      id: 'gemini',
      displayName: 'Gemini',
      description: 'Reuse your local Google Gemini subscription and file tools.',
      enabled: false,
      available: false,
      command: 'gemini',
      args: ['--experimental-acp'],
      defaultModel: 'gemini-2.5-pro',
      installState: 'not_installed',
      installable: true,
      updateAvailable: false,
      registryMirror: 'official',
      capabilities: { ...defaultCaps }
    },
    {
      engineType: 'acp:dsh',
      presetId: 'dsh',
      id: 'dsh',
      displayName: 'DSH',
      description: 'Connect your local DSH agent directly with no API key.',
      enabled: false,
      available: false,
      command: 'dsh',
      args: ['--profile', 'acp'],
      defaultModel: 'deepseek-reasoner',
      installState: 'not_installed',
      installable: false,
      updateAvailable: false,
      registryMirror: 'official',
      capabilities: { ...defaultCaps }
    },
    {
      engineType: 'acp:opencode',
      presetId: 'opencode',
      id: 'opencode',
      displayName: 'OpenCode',
      description: 'Connect your local OpenCode agent directly with no API key.',
      enabled: false,
      available: false,
      command: 'opencode',
      args: ['acp'],
      defaultModel: 'gpt-4.1',
      installState: 'not_installed',
      installable: true,
      updateAvailable: false,
      registryMirror: 'official',
      capabilities: { ...defaultCaps }
    }
  ];
}

export const DEFAULT_PRODUCTION_CLOUD_SERVER_URL = 'https://fugue-cloud.ravokitor.com';

export function defaultCloudConnectionStatus(): CloudConnectionStatus {
  return {
    loggedIn: false,
    serverUrl: DEFAULT_PRODUCTION_CLOUD_SERVER_URL,
    deviceId: 'local-device',
    deviceName: 'This Device',
    hostRelayEnabled: false,
    relayConnected: false,
    e2eeUnlocked: false,
    availableOAuthProviders: ['github', 'google', 'apple'],
    devices: []
  };
}

export function inferTrustDomainFromBaseUrl(baseUrl?: string): ModelTrustDomain {
  if (!baseUrl) {
    return 'public_cloud';
  }
  const lower = baseUrl.toLowerCase();
  if (
    lower.includes('127.0.0.1') ||
    lower.includes('localhost') ||
    lower.includes('[::1]')
  ) {
    return 'private_local';
  }
  if (lower.includes('.internal') || lower.includes('.local')) {
    return 'enterprise_lan';
  }
  return 'public_cloud';
}

export function defaultDialectForProvider(provider: ProviderFamily): ProviderDialect {
  if (provider === 'anthropic') {
    return 'anthropic-messages';
  }
  if (provider === 'gemini') {
    return 'gemini-native';
  }
  return 'openai-standard';
}

export function createDemoFetchedModels(
  provider: ProviderFamily,
  accountId?: string
): ProviderFetchedModelItem[] {
  if (provider === 'anthropic') {
    return [
      {
        id: 'claude-sonnet-4-5',
        displayName: 'Anthropic Claude Sonnet 4.5',
        provider: 'anthropic',
        providerId: 'anthropic',
        dialect: 'anthropic-messages',
        maxContextWindow: 200_000,
        effectiveContextLimit: 180_000,
        maxOutputTokens: 16_384,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'max']
      },
      {
        id: 'claude-opus-4-1',
        displayName: 'Anthropic Claude Opus 4.1',
        provider: 'anthropic',
        providerId: 'anthropic',
        dialect: 'anthropic-messages',
        maxContextWindow: 200_000,
        effectiveContextLimit: 160_000,
        maxOutputTokens: 16_384,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'max']
      }
    ];
  }
  if (provider === 'gemini') {
    return [
      {
        id: 'gemini-2.5-pro',
        displayName: 'Google Gemini 2.5 Pro',
        provider: 'gemini',
        providerId: 'gemini',
        dialect: 'gemini-native',
        maxContextWindow: 1_048_576,
        effectiveContextLimit: 320_000,
        maxOutputTokens: 65_536,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      },
      {
        id: 'gemini-2.5-flash',
        displayName: 'Google Gemini 2.5 Flash',
        provider: 'gemini',
        providerId: 'gemini',
        dialect: 'gemini-native',
        maxContextWindow: 1_048_576,
        effectiveContextLimit: 256_000,
        maxOutputTokens: 65_536,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      }
    ];
  }
  const resolvedAccount = accountId?.trim().toLowerCase() || 'openai';
  if (resolvedAccount === 'deepseek') {
    return [
      {
        id: 'deepseek-chat',
        displayName: 'DeepSeek Chat (V3)',
        provider: 'openai-compat',
        providerId: 'deepseek',
        dialect: 'deepseek-reasoning',
        maxContextWindow: 128_000,
        effectiveContextLimit: 104_000,
        maxOutputTokens: 8_192,
        thinkingSupport: 'none'
      },
      {
        id: 'deepseek-reasoner',
        displayName: 'DeepSeek Reasoner',
        provider: 'openai-compat',
        providerId: 'deepseek',
        dialect: 'deepseek-reasoning',
        maxContextWindow: 128_000,
        effectiveContextLimit: 104_000,
        maxOutputTokens: 16_384,
        thinkingSupport: 'always_on'
      }
    ];
  }
  if (resolvedAccount !== 'openai') {
    return [
      {
        id: 'qwen3-coder-plus',
        displayName: 'Qwen3 Coder Plus',
        provider: 'openai-compat',
        providerId: resolvedAccount,
        dialect: 'openai-standard',
        maxContextWindow: 262_144,
        effectiveContextLimit: 192_000,
        maxOutputTokens: 16_384,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      }
    ];
  }
  return [
    {
      id: 'gpt-4.1',
      displayName: 'OpenAI GPT-4.1',
      provider: 'openai-compat',
      providerId: 'openai',
      dialect: 'openai-standard',
      maxContextWindow: 1_047_576,
      effectiveContextLimit: 256_000,
      maxOutputTokens: 32_768,
      thinkingSupport: 'none'
    },
    {
      id: 'o3',
      displayName: 'OpenAI o3',
      provider: 'openai-compat',
      providerId: 'openai',
      dialect: 'openai-standard',
      maxContextWindow: 200_000,
      effectiveContextLimit: 160_000,
      maxOutputTokens: 100_000,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high']
    }
  ];
}
