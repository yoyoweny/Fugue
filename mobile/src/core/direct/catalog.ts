import type { ProviderDialect, ProviderFamily } from '@fugue/protocol';
import type { DirectVendorSlotId, MobileDirectModelSpec } from '../mobile-types';

export const DEFAULT_VENDOR_BASE_URLS: Readonly<Record<DirectVendorSlotId, string>> = {
  deepseek: 'https://api.deepseek.com/v1',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  custom: 'https://api.openai.com/v1'
};

export const BUILTIN_DIRECT_MODELS: readonly MobileDirectModelSpec[] = [
  {
    modelId: 'deepseek-reasoner',
    displayName: 'DeepSeek R1',
    slotId: 'deepseek',
    provider: 'openai-compat',
    dialect: 'deepseek-reasoning',
    baseUrl: DEFAULT_VENDOR_BASE_URLS.deepseek,
    supportsThinking: true,
    supportsVision: false,
    enabled: true
  },
  {
    modelId: 'deepseek-chat',
    displayName: 'DeepSeek V3',
    slotId: 'deepseek',
    provider: 'openai-compat',
    dialect: 'openai-standard',
    baseUrl: DEFAULT_VENDOR_BASE_URLS.deepseek,
    supportsThinking: false,
    supportsVision: false,
    enabled: true
  },
  {
    modelId: 'claude-sonnet-4-5',
    displayName: 'Claude Sonnet 4.5',
    slotId: 'anthropic',
    provider: 'anthropic',
    dialect: 'anthropic-messages',
    baseUrl: DEFAULT_VENDOR_BASE_URLS.anthropic,
    supportsThinking: true,
    supportsVision: true,
    enabled: true
  },
  {
    modelId: 'gpt-4.1',
    displayName: 'GPT-4.1',
    slotId: 'openai',
    provider: 'openai-compat',
    dialect: 'openai-standard',
    baseUrl: DEFAULT_VENDOR_BASE_URLS.openai,
    supportsThinking: false,
    supportsVision: true,
    enabled: true
  },
  {
    modelId: 'o4-mini',
    displayName: 'o4-mini',
    slotId: 'openai',
    provider: 'openai-compat',
    dialect: 'openai-standard',
    baseUrl: DEFAULT_VENDOR_BASE_URLS.openai,
    supportsThinking: true,
    supportsVision: true,
    enabled: true
  },
  {
    modelId: 'gemini-2.5-pro',
    displayName: 'Gemini 2.5 Pro',
    slotId: 'gemini',
    provider: 'gemini',
    dialect: 'gemini-native',
    baseUrl: DEFAULT_VENDOR_BASE_URLS.gemini,
    supportsThinking: true,
    supportsVision: true,
    enabled: true
  },
  {
    modelId: 'gemini-2.5-flash',
    displayName: 'Gemini 2.5 Flash',
    slotId: 'gemini',
    provider: 'gemini',
    dialect: 'gemini-native',
    baseUrl: DEFAULT_VENDOR_BASE_URLS.gemini,
    supportsThinking: true,
    supportsVision: true,
    enabled: true
  }
];

export function inferDirectModelSpec(params: {
  modelId: string;
  slotId: DirectVendorSlotId;
  displayName?: string;
  baseUrl?: string;
}): MobileDirectModelSpec {
  const provider: ProviderFamily =
    params.slotId === 'anthropic'
      ? 'anthropic'
      : params.slotId === 'gemini'
        ? 'gemini'
        : 'openai-compat';
  const lower = params.modelId.toLowerCase();
  const dialect: ProviderDialect =
    provider === 'anthropic'
      ? 'anthropic-messages'
      : provider === 'gemini'
        ? 'gemini-native'
        : lower.includes('reasoner') || lower.includes('r1')
          ? 'deepseek-reasoning'
          : 'openai-standard';
  const supportsThinking =
    dialect === 'deepseek-reasoning' ||
    lower.includes('o1') ||
    lower.includes('o3') ||
    lower.includes('o4') ||
    lower.includes('sonnet-4') ||
    lower.includes('opus-4') ||
    lower.includes('gemini-2.5') ||
    lower.includes('gemini-3');

  return {
    modelId: params.modelId.trim(),
    displayName: params.displayName?.trim() || params.modelId.trim(),
    slotId: params.slotId,
    provider,
    dialect,
    baseUrl: params.baseUrl?.trim() || DEFAULT_VENDOR_BASE_URLS[params.slotId],
    supportsThinking,
    supportsVision: provider !== 'openai-compat' || !lower.includes('deepseek'),
    enabled: true
  };
}
