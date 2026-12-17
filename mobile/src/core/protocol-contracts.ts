import type {
  AcpAgentDescriptor,
  AcpPresetId,
  AgentCreateRpcParams,
  AgentEngineType,
  AgentEventPayload,
  AgentInstanceSummary,
  AgentLifecycleState,
  AgentPlanSnapshot,
  AgentPlanStep,
  CanonicalMessage,
  ChatFileAttachment,
  ChatImageAttachment,
  CloudAuthProvider,
  CloudAuthSession,
  CloudClockSyncResponse,
  CloudConnectionStatus,
  CloudDeltaPullResponse,
  CloudDeltaPushEventAck,
  CloudDeltaPushItemAck,
  CloudDeltaPushRequest,
  CloudDeltaPushResponse,
  CloudDeviceEngineCapability,
  CloudDevicePlatform,
  CloudDeviceSummary,
  CloudLanPairingInfo,
  CloudPushTokenRegistration,
  CloudRelayFrame,
  CloudRevokeDeviceRpcParams,
  CloudRevokeDeviceRpcResult,
  CloudSyncConversationEventType,
  CloudSyncDomain,
  CloudSyncEventPushInput,
  CloudSyncEventRecord,
  CloudSyncItemKind,
  CloudSyncItemPushInput,
  CloudSyncItemRecord,
  CloudSyncPullResponse,
  CloudSyncPushRequest,
  CloudSyncPushResponse,
  CloudUserProfile,
  E2eeEncryptedEnvelope,
  EventEnvelope,
  ExecutionPermissionMode,
  ExplicitReasoningEffort,
  GeneralUserPreferences,
  PersistedChatItem,
  PersistedPendingApproval,
  PersistedToolStep,
  ProjectWorkspace,
  ProviderDialect,
  ProviderFamily,
  ProviderModelConfigItem,
  ReasoningEffortLevel,
  SessionAbortRpcParams,
  SessionAbortRpcResult,
  SessionAnswerChoiceRpcParams,
  SessionAnswerChoiceRpcResult,
  SessionApproveToolRpcParams,
  SessionApproveToolRpcResult,
  SessionGetHistoryRpcParams,
  SessionGetHistoryRpcResult,
  SessionSendRpcParams,
  SessionSendRpcResult,
  SkillDetail,
  SkillSummary,
  SwarmBoardEntry,
  SwarmSessionSnapshot,
  SwarmWorkerStatus,
  SyncedConversationMessagePayload,
  SyncedConversationMetaPayload,
  TokenUsage,
  UserChoiceAnswer,
  UserChoiceOption,
  UserChoiceRequest,
  WorkspaceGitDiffRpcResult,
  WorkspaceGitFileChange
} from '../../../packages/protocol/src/index';

export const ALL_CLOUD_DEVICE_PLATFORMS: readonly CloudDevicePlatform[] = [
  'macos',
  'windows',
  'linux',
  'ios',
  'android',
  'harmonyos',
  'harmonyos-pc',
  'web'
];

export const ALL_CLOUD_SYNC_DOMAINS: readonly CloudSyncDomain[] = [
  'providers_and_models',
  'skills_and_memory',
  'preferences',
  'standalone_sessions'
];

export const ALL_CLOUD_SYNC_ITEM_KINDS: readonly CloudSyncItemKind[] = [
  'provider',
  'model',
  'skill',
  'memory',
  'preference',
  'conversation_meta'
];

export type {
  AcpAgentDescriptor,
  AcpPresetId,
  AgentCreateRpcParams,
  AgentEngineType,
  AgentEventPayload,
  AgentInstanceSummary,
  AgentLifecycleState,
  AgentPlanSnapshot,
  AgentPlanStep,
  CanonicalMessage,
  ChatFileAttachment,
  ChatImageAttachment,
  CloudAuthProvider,
  CloudAuthSession,
  CloudClockSyncResponse,
  CloudConnectionStatus,
  CloudDeltaPullResponse,
  CloudDeltaPushEventAck,
  CloudDeltaPushItemAck,
  CloudDeltaPushRequest,
  CloudDeltaPushResponse,
  CloudDeviceEngineCapability,
  CloudDevicePlatform,
  CloudDeviceSummary,
  CloudLanPairingInfo,
  CloudPushTokenRegistration,
  CloudRelayFrame,
  CloudRevokeDeviceRpcParams,
  CloudRevokeDeviceRpcResult,
  CloudSyncConversationEventType,
  CloudSyncDomain,
  CloudSyncEventPushInput,
  CloudSyncEventRecord,
  CloudSyncItemKind,
  CloudSyncItemPushInput,
  CloudSyncItemRecord,
  CloudSyncPullResponse,
  CloudSyncPushRequest,
  CloudSyncPushResponse,
  CloudUserProfile,
  E2eeEncryptedEnvelope,
  EventEnvelope,
  ExecutionPermissionMode,
  ExplicitReasoningEffort,
  GeneralUserPreferences,
  PersistedChatItem,
  PersistedPendingApproval,
  PersistedToolStep,
  ProjectWorkspace,
  ProviderDialect,
  ProviderFamily,
  ProviderModelConfigItem,
  ReasoningEffortLevel,
  SessionAbortRpcParams,
  SessionAbortRpcResult,
  SessionAnswerChoiceRpcParams,
  SessionAnswerChoiceRpcResult,
  SessionApproveToolRpcParams,
  SessionApproveToolRpcResult,
  SessionGetHistoryRpcParams,
  SessionGetHistoryRpcResult,
  SessionSendRpcParams,
  SessionSendRpcResult,
  SkillDetail,
  SkillSummary,
  SwarmBoardEntry,
  SwarmSessionSnapshot,
  SwarmWorkerStatus,
  SyncedConversationMessagePayload,
  SyncedConversationMetaPayload,
  TokenUsage,
  UserChoiceAnswer,
  UserChoiceOption,
  UserChoiceRequest,
  WorkspaceGitDiffRpcResult,
  WorkspaceGitFileChange
};

export const MOBILE_CLOUD_SYNC_DOMAINS: readonly CloudSyncDomain[] = [
  'providers_and_models',
  'skills_and_memory',
  'preferences',
  'standalone_sessions'
];

export const POCKET_DIRECT_NODE_ID = 'pocket-direct';
export const PLACEHOLDER_CLOUD_SERVER_URL = 'https://cloud.fugue.app';
export const DEFAULT_CLOUD_SERVER_URL: string =
  (typeof process !== 'undefined'
    ? (process.env.EXPO_PUBLIC_FUGUE_CLOUD_SERVER_URL ?? '')
    : ''
  )
    .trim()
    .replace(/\/+$/, '') || PLACEHOLDER_CLOUD_SERVER_URL;
export const GENERAL_WORKSPACE_PROJECT_ID = 'proj-general';
export const MOBILE_APP_VERSION = '0.8.0';
export const MAX_DIAGNOSTIC_LOG_ENTRIES = 100;

export type ThemeTint = 'graphite' | 'mist' | 'paper' | 'oled';
export type FontScalePreset = 'normal' | 'large';
export type WorkspaceRootState = 'onboarding' | 'ready_empty' | 'active_chat' | 'degraded';

export type MobileUiErrorCode =
  | 'ERR_MISSING_API_KEY'
  | 'ERR_HOST_OFFLINE'
  | 'ERR_AUTH_FAILED'
  | 'ERR_RATE_LIMIT'
  | 'ERR_NETWORK'
  | 'ERR_E2EE_PASSPHRASE'
  | 'ERR_LAN_UNREACHABLE'
  | 'ERR_RPC_FAILED';

export interface MobileUiError {
  code: MobileUiErrorCode;
  params?: Record<string, string>;
  targetKey?: string;
  timestamp: number;
}

/**
 * Aligned with desktop `PendingToolApproval` (`apps/desktop/src/state/demo-data.ts`).
 */
export interface PendingToolApproval {
  callId: string;
  scopedKey?: string;
  projectId: string;
  agentId: string;
  runId: string;
  toolName: string;
  args: Record<string, unknown>;
  requestedAt: number;
  status: 'pending' | 'approved' | 'rejected';
  feedback?: string;
}

export interface MobileChatMessage extends PersistedChatItem {
  streaming?: boolean;
  optimistic?: boolean;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  thinkingDurationMs?: number;
  usage?: TokenUsage;
  diffIds?: string[];
  calibratedTsMs?: number;
  sourceDeviceId?: string;
}

export interface MobileDiffEntry {
  id: string;
  projectId: string;
  agentId: string;
  filePath: string;
  toolName: string;
  additions: number;
  deletions: number;
  diffPreview: string;
  updatedAt: number;
}

export type MobileArtifactLanguage = 'html' | 'svg' | 'mermaid';

export interface MobileArtifactItem {
  id: string;
  messageId: string;
  title: string;
  language: MobileArtifactLanguage;
  code: string;
  createdAt: number;
}

export type DirectVendorSlotId = 'deepseek' | 'openai' | 'anthropic' | 'gemini' | 'custom';

export interface MobileDirectCredential {
  slotId: DirectVendorSlotId;
  provider: ProviderFamily;
  dialect: ProviderDialect;
  apiKey: string;
  baseUrl?: string;
  updatedAt: number;
}

export interface MobileDirectModelSpec {
  modelId: string;
  displayName: string;
  slotId: DirectVendorSlotId;
  provider: ProviderFamily;
  dialect: ProviderDialect;
  baseUrl?: string;
  supportsThinking: boolean;
  supportsVision: boolean;
  defaultReasoningEffort?: ReasoningEffortLevel;
  enabled: boolean;
}

export interface StandaloneMobileSession {
  sessionId: string;
  title: string;
  modelId: string;
  reasoningEffort: ReasoningEffortLevel;
  messages: MobileChatMessage[];
  artifacts: MobileArtifactItem[];
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
}

export interface QueuedMobilePrompt {
  id: string;
  targetKey: string;
  prompt: string;
  attachments?: ChatImageAttachment[];
  fileAttachments?: ChatFileAttachment[];
  reasoningEffort?: ReasoningEffortLevel;
  swarmMode?: boolean;
  createdAt: number;
}

export interface LanHostRecord {
  deviceId: string;
  name: string;
  host: string;
  port: number;
  token: string;
  online: boolean;
  latencyMs?: number;
  lastSeenAt: number;
  platform: CloudDevicePlatform;
  activeRunCount: number;
  engines: CloudDeviceEngineCapability[];
}

export interface HostNodeSummary extends CloudDeviceSummary {
  transport?: 'lan' | 'cloud';
  latencyMs?: number;
}

export type DiagnosticLogCategory = 'lan' | 'relay' | 'sync' | 'provider' | 'auth';
export type DiagnosticLogLevel = 'info' | 'warn' | 'error';

export interface DiagnosticLogEntry {
  id: string;
  timestamp: number;
  category: DiagnosticLogCategory;
  level: DiagnosticLogLevel;
  summary: string;
  detail?: string;
}

export interface AndroidReleaseUpdateInfo {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  apkDownloadUrl?: string;
  apkSizeBytes?: number;
  releaseUrl: string;
  releaseNotes?: string;
}

/**
 * E2EE payload schemas across both v0.8 Per-Item LWW records and legacy 4-domain `CloudSyncDomain` buckets.
 */
export interface SyncedProviderItemPayload {
  slotId: DirectVendorSlotId;
  provider: ProviderFamily;
  dialect: ProviderDialect;
  apiKey: string;
  baseUrl?: string;
  updatedAt: number;
  deleted?: boolean;
}

export interface SyncedMemoryItemPayload {
  content: string;
  updatedAt: number;
}

export interface SyncedPreferenceItemPayload {
  key: string;
  value: unknown;
  updatedAt: number;
}

export interface SyncedProvidersAndModelsPayload {
  credentials?:
    | MobileDirectCredential[]
    | {
        accounts?: Record<
          string,
          {
            provider: ProviderFamily;
            dialect?: ProviderDialect;
            apiKey: string;
            baseUrl?: string;
          }
        >;
      };
  providerKeys?: Record<
    string,
    {
      provider?: ProviderFamily;
      dialect?: ProviderDialect;
      apiKey: string;
      baseUrl?: string;
      updatedAt?: number;
    }
  >;
  models?: MobileDirectModelSpec[];
  configuredModels?: ProviderModelConfigItem[];
  updatedAt?: number;
}

export interface SyncedSkillEntry {
  id: string;
  slug: string;
  name: string;
  description: string;
  enabled: boolean;
  content: string;
  updatedAt: number;
}

export interface SyncedSkillsAndMemoryPayload {
  skills: SyncedSkillEntry[];
  globalMemory: string;
  globalMemoryUpdatedAt: number;
}

export interface SyncedPreferencesPayload {
  theme?: 'system' | 'dark' | 'light';
  themeTint?: ThemeTint;
  fontScalePreset?: FontScalePreset;
  compactMode?: boolean;
  locale?: 'system' | 'zh-CN' | 'en';
  hapticsEnabled?: boolean;
  pushNotifications?: {
    approvals: boolean;
    runCompleted: boolean;
    swarmAlerts: boolean;
  };
  generalPreferences?: Partial<GeneralUserPreferences>;
  updatedAt: number;
}

export interface DesktopStandaloneSyncedRecord {
  agent: AgentInstanceSummary;
  messages: CanonicalMessage[];
}

export interface SyncedStandaloneSessionsPayload {
  sessions: Array<StandaloneMobileSession | DesktopStandaloneSyncedRecord>;
  mobileSessions?: StandaloneMobileSession[];
  updatedAt?: number;
}

export function buildInteractionScopedKey(
  projectId: string,
  agentId: string,
  runId: string | undefined,
  callId: string
): string {
  return `${projectId}:${agentId}:${runId ?? ''}:${callId}`;
}

export function formatEngineBadgeLabel(engineType: AgentEngineType): string {
  switch (engineType) {
    case 'acp:claude-code':
      return 'Claude Code';
    case 'acp:codex':
    case 'bridge:codex':
      return 'Codex';
    case 'acp:gemini':
      return 'Gemini CLI';
    case 'acp:dsh':
      return 'DSH';
    case 'acp:opencode':
    case 'bridge:opencode':
      return 'OpenCode';
    case 'native':
      return 'Fugue Native';
    default:
      if (engineType.startsWith('acp:custom:')) {
        return engineType.slice('acp:custom:'.length) || 'Custom ACP';
      }
      return engineType;
  }
}

const ARTIFACT_FENCE_REGEX = /```(html|svg|mermaid)\s*\n([\s\S]*?)```/gi;

export function extractArtifactsFromMarkdown(
  markdown: string,
  messageId: string,
  createdAt: number
): MobileArtifactItem[] {
  if (!markdown || !markdown.includes('```')) {
    return [];
  }
  const results: MobileArtifactItem[] = [];
  let match: RegExpExecArray | null;
  ARTIFACT_FENCE_REGEX.lastIndex = 0;
  let index = 0;
  while ((match = ARTIFACT_FENCE_REGEX.exec(markdown)) !== null) {
    const rawLang = (match[1] ?? '').toLowerCase();
    const code = (match[2] ?? '').trim();
    if (!code) {
      continue;
    }
    if (rawLang !== 'html' && rawLang !== 'svg' && rawLang !== 'mermaid') {
      continue;
    }
    const language = rawLang as MobileArtifactLanguage;
    const titleMatch =
      language === 'html'
        ? /<title>([^<]+)<\/title>/i.exec(code)
        : language === 'svg'
          ? /aria-label="([^"]+)"/i.exec(code)
          : null;
    const fallbackTitle =
      language === 'html'
        ? `HTML Canvas #${index + 1}`
        : language === 'svg'
          ? `SVG Graphic #${index + 1}`
          : `Mermaid Diagram #${index + 1}`;
    results.push({
      id: `artifact-${messageId}-${index}`,
      messageId,
      title: titleMatch?.[1]?.trim() || fallbackTitle,
      language,
      code,
      createdAt
    });
    index += 1;
  }
  return results;
}

export function summarizeDiffCounts(diffText: string): { additions: number; deletions: number } {
  if (!diffText) {
    return { additions: 0, deletions: 0 };
  }
  let additions = 0;
  let deletions = 0;
  const lines = diffText.split('\n');
  for (const line of lines) {
    if (line.startsWith('+++') || line.startsWith('---')) {
      continue;
    }
    if (line.startsWith('+')) {
      additions += 1;
    } else if (line.startsWith('-')) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}

const BEARER_HEADER_REGEX = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const API_HEADER_REGEX = /\b(x-api-key|x-goog-api-key|authorization)\s*[:=]\s*[^\s,;'"}\]]+/gi;
const QUERY_SECRET_REGEX =
  /([?&](?:token|accessToken|refreshToken|pairingToken|apiKey|api_key|key|secret|password)=)[^&\s"'#]+/gi;
const JSON_SECRET_REGEX =
  /("(?:apiKey|api_key|accessToken|refreshToken|pairingToken|token|secret|password|passphrase)"\s*:\s*")[^"]+(")/gi;
const VENDOR_KEY_PREFIX_REGEX = new RegExp(
  `\\b(?:${['s' + 'k', 'ant', 'rk', 'pk', 'ghp', 'gho', 'github_pat'].join('|')})-[A-Za-z0-9_-]{8,}\\b`,
  'g'
);
const GOOGLE_KEY_REGEX = /\bAIza[0-9A-Za-z_-]{16,}\b/g;

/**
 * Scrubs Bearer tokens, query tokens, JSON secret values, and vendor API key tokens
 * from diagnostic log messages and exported troubleshooting reports.
 */
export function redactDiagnosticText(raw: string): string {
  if (!raw) {
    return '';
  }
  return raw
    .replace(BEARER_HEADER_REGEX, 'Bearer [REDACTED]')
    .replace(API_HEADER_REGEX, '$1: [REDACTED]')
    .replace(QUERY_SECRET_REGEX, '$1[REDACTED]')
    .replace(JSON_SECRET_REGEX, '$1[REDACTED]$2')
    .replace(VENDOR_KEY_PREFIX_REGEX, '[REDACTED_KEY]')
    .replace(GOOGLE_KEY_REGEX, '[REDACTED_KEY]');
}
