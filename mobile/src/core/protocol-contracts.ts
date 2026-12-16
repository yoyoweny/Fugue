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
  CloudConnectionStatus,
  CloudDeviceEngineCapability,
  CloudDevicePlatform,
  CloudDeviceSummary,
  CloudPushTokenRegistration,
  CloudRelayFrame,
  CloudSyncDomain,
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
  TokenUsage,
  UserChoiceAnswer,
  UserChoiceOption,
  UserChoiceRequest,
  WorkspaceGitDiffRpcResult,
  WorkspaceGitFileChange
} from '../../../packages/protocol/src/index';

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
  CloudConnectionStatus,
  CloudDeviceEngineCapability,
  CloudDevicePlatform,
  CloudDeviceSummary,
  CloudPushTokenRegistration,
  CloudRelayFrame,
  CloudSyncDomain,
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
export const DEFAULT_CLOUD_SERVER_URL = 'https://cloud.fugue.app';
export const GENERAL_WORKSPACE_PROJECT_ID = 'proj-general';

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

/**
 * E2EE payload schemas across the 4 `CloudSyncDomain` buckets.
 * Designed with tolerant optional fields for seamless four-way desktop <-> mobile interoperability.
 */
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
