import {
  EXPLICIT_REASONING_EFFORTS,
  inferProviderAccountId,
  type ModelTrustDomain,
  type ProviderCredentialStatus,
  type ProviderDialect,
  type ProviderFamily,
  type ReasoningEffortLevel
} from '@fugue/protocol';

export const FLAT_SECTION_HEADING_CLASS =
  'pb-2.5 border-b border-[var(--edge-whisper)] text-[12.5px] font-semibold text-[var(--ink-primary)]';

export const INPUT_FIELD_CLASS =
  'rounded-lg bg-[var(--surface-field)] ring-1 ring-inset ring-[var(--edge-whisper)] focus:outline-none focus:ring-[var(--accent-focus-ring)] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]';

export type ProviderSelectionId =
  | 'openai'
  | 'deepseek'
  | 'anthropic'
  | 'gemini'
  | 'custom'
  | 'bridge:codex'
  | 'bridge:opencode'
  | 'oauth';

export interface ApiProviderPreset {
  id: 'openai' | 'deepseek' | 'anthropic' | 'gemini' | 'custom';
  label: string;
  family: ProviderFamily;
  dialect: ProviderDialect;
  defaultBaseUrl: string;
}

export const API_PRESETS: readonly ApiProviderPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    family: 'openai-compat',
    dialect: 'openai-standard',
    defaultBaseUrl: 'https://api.openai.com/v1'
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    family: 'openai-compat',
    dialect: 'deepseek-reasoning',
    defaultBaseUrl: 'https://api.deepseek.com/v1'
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    family: 'anthropic',
    dialect: 'anthropic-messages',
    defaultBaseUrl: 'https://api.anthropic.com/v1'
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    family: 'gemini',
    dialect: 'gemini-native',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta'
  },
  {
    id: 'custom',
    label: '',
    family: 'openai-compat',
    dialect: 'openai-standard',
    defaultBaseUrl: ''
  }
];

export const EFFORT_LEVELS: readonly ReasoningEffortLevel[] = [
  'default',
  ...EXPLICIT_REASONING_EFFORTS
];

export type CredentialVisualState = 'none' | 'verified' | 'unverified' | 'invalid';

export function resolveCredentialVisualState(
  cred: ProviderCredentialStatus | undefined
): CredentialVisualState {
  if (!cred || !cred.configured || cred.source === 'none') {
    return 'none';
  }
  if (cred.verificationStatus === 'invalid') {
    return 'invalid';
  }
  if (cred.verificationStatus === 'verified') {
    return 'verified';
  }
  return 'unverified';
}

export function inferManualDialect(
  modelId: string,
  baseUrl: string,
  fallback: ProviderDialect
): ProviderDialect {
  if (fallback === 'anthropic-messages' || fallback === 'gemini-native') {
    return fallback;
  }
  const lowerId = modelId.trim().toLowerCase();
  if (/(?:^|\/)deepseek/i.test(lowerId)) return 'deepseek-reasoning';
  if (/(?:^|\/)(?:qwen|qwq)/i.test(lowerId)) return 'qwen-compatible';
  if (/(?:^|\/)(?:glm|chatglm)/i.test(lowerId)) return 'glm-compatible';
  if (/(?:^|\/)(?:minimax|abab)/i.test(lowerId)) return 'minimax-compatible';

  const lowerUrl = baseUrl.trim().toLowerCase();
  if (lowerUrl.includes('deepseek')) return 'deepseek-reasoning';
  if (lowerUrl.includes('dashscope') || lowerUrl.includes('aliyuncs')) return 'qwen-compatible';
  if (lowerUrl.includes('bigmodel.cn') || lowerUrl.includes('zhipu')) return 'glm-compatible';
  if (lowerUrl.includes('minimax')) return 'minimax-compatible';
  return fallback;
}

export function inferTrustDomainFromBaseUrl(baseUrl: string): ModelTrustDomain {
  const trimmed = baseUrl.trim();
  if (!trimmed) {
    return 'public_cloud';
  }
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '0.0.0.0' ||
      host.endsWith('.local')
    ) {
      return 'private_local';
    }
  } catch {
    // Non-URL string; keep public_cloud default.
  }
  return 'public_cloud';
}

const VALID_PROVIDER_SELECTIONS: ReadonlySet<string> = new Set<ProviderSelectionId>([
  'openai',
  'deepseek',
  'anthropic',
  'gemini',
  'custom',
  'bridge:codex',
  'bridge:opencode',
  'oauth'
]);

export function isProviderSelectionId(value: string | null | undefined): value is ProviderSelectionId {
  return typeof value === 'string' && VALID_PROVIDER_SELECTIONS.has(value);
}

export function resolveCredentialForPreset(
  preset: ApiProviderPreset,
  providerAccounts: readonly ProviderCredentialStatus[] | undefined,
  legacyCredentials: readonly ProviderCredentialStatus[]
): ProviderCredentialStatus | undefined {
  if (providerAccounts && providerAccounts.length > 0) {
    return providerAccounts.find((account) => account.providerId === preset.id);
  }
  const familyCred = legacyCredentials.find((c) => c.provider === preset.family);
  if (!familyCred) {
    return undefined;
  }
  if (preset.family !== 'openai-compat') {
    return familyCred;
  }
  if (!familyCred.configured) {
    return undefined;
  }
  const inferred = inferProviderAccountId({
    provider: familyCred.provider,
    providerId: familyCred.providerId,
    baseUrl: familyCred.baseUrl
  });
  return inferred === preset.id ? familyCred : undefined;
}

export function splitCommandArgs(raw: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaping = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }

  if (escaping) {
    current += '\\';
  }
  if (current.length > 0) {
    args.push(current);
  }
  return args;
}
