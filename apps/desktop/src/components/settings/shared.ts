import {
  EXPLICIT_REASONING_EFFORTS,
  inferProviderAccountId,
  isAcpEngineType,
  type AcpPresetId,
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

export type AcpSelectionId =
  | 'acp:claude-code'
  | 'acp:codex'
  | 'acp:gemini'
  | 'acp:dsh'
  | 'acp:opencode'
  | `acp:custom:${string}`
  | 'acp:new';

export type ProviderSelectionId =
  | 'openai'
  | 'deepseek'
  | 'anthropic'
  | 'gemini'
  | 'custom'
  | AcpSelectionId
  | 'bridge:codex'
  | 'bridge:opencode'
  | 'oauth';

export interface NativeAgentPreset {
  id: AcpPresetId;
  engineType: `acp:${AcpPresetId}`;
  displayName: string;
  defaultCommand: string;
  defaultArgs: readonly string[];
  authHint: string;
  descriptionZh: string;
  descriptionEn: string;
}

export const BUILT_IN_ACP_PRESETS: readonly NativeAgentPreset[] = [
  {
    id: 'dsh',
    engineType: 'acp:dsh',
    displayName: 'DSH',
    defaultCommand: 'dsh',
    defaultArgs: ['--profile', 'acp'],
    authHint: 'dsh login',
    descriptionZh: '直接复用本机 DSH 智能体与工作区执行环境，免配置 API 密钥。',
    descriptionEn:
      'Connects directly to your local DSH agent and workspace runtime with no API key.'
  },
  {
    id: 'claude-code',
    engineType: 'acp:claude-code',
    displayName: 'Claude Code',
    defaultCommand: 'claude',
    defaultArgs: ['--acp'],
    authHint: 'claude login',
    descriptionZh: '直接复用本机 Claude 订阅与原厂代码工具，无需额外配置 API Key。',
    descriptionEn:
      'Reuses your local Claude subscription and native coding tools with no separate API key.'
  },
  {
    id: 'codex',
    engineType: 'acp:codex',
    displayName: 'Codex',
    defaultCommand: 'codex',
    defaultArgs: ['--acp'],
    authHint: 'codex login',
    descriptionZh: '直接复用本机 ChatGPT / Codex 订阅与原厂工作区能力，配额不足时可自动切换模型。',
    descriptionEn:
      'Reuses your local ChatGPT / Codex subscription and native workspace tools, with automatic backup model switching.'
  },
  {
    id: 'gemini',
    engineType: 'acp:gemini',
    displayName: 'Gemini CLI',
    defaultCommand: 'gemini',
    defaultArgs: ['--experimental-acp'],
    authHint: 'gemini auth',
    descriptionZh: '直接连接本机 Gemini CLI 订阅与本地搜索、代码编辑能力。',
    descriptionEn:
      'Connects directly to your local Gemini CLI subscription and built-in workspace tools.'
  },
  {
    id: 'opencode',
    engineType: 'acp:opencode',
    displayName: 'OpenCode',
    defaultCommand: 'opencode',
    defaultArgs: ['acp'],
    authHint: 'opencode auth login',
    descriptionZh: '直接复用本机 OpenCode 多模型智能体与本地工作区工具。',
    descriptionEn: 'Reuses your local OpenCode agent setup and native workspace tools.'
  }
];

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

const VALID_PROVIDER_SELECTIONS: ReadonlySet<string> = new Set<string>([
  'openai',
  'deepseek',
  'anthropic',
  'gemini',
  'custom',
  'bridge:codex',
  'bridge:opencode',
  'oauth',
  'acp:new'
]);

export function isAcpSelectionId(value: string | null | undefined): value is AcpSelectionId {
  if (typeof value !== 'string') {
    return false;
  }
  return value === 'acp:new' || isAcpEngineType(value);
}

export function isProviderSelectionId(value: string | null | undefined): value is ProviderSelectionId {
  if (typeof value !== 'string') {
    return false;
  }
  return VALID_PROVIDER_SELECTIONS.has(value) || isAcpEngineType(value);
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
