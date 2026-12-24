import type {
  AgentEngineType, AgentInstanceSummary, AgentPlanSnapshot, AnchoredStateCard,
  CanonicalMessage, ChatFileAttachment, ChatImageAttachment, CloudDeviceEngineCapability,
  CloudDevicePlatform, CloudDeviceSummary, CloudSyncDomain, GeneralUserPreferences,
  MessageOriginEngineType, PeerHandoffMetadata, PeerOriginMetadata,
  PersistedChatItem, ProviderDialect, ProviderFamily,
  ProviderModelConfigItem, ReasoningEffortLevel, SyncedConversationMessagePayload, TokenUsage
} from '@fugue/protocol';

export const MOBILE_CLOUD_SYNC_DOMAINS: readonly CloudSyncDomain[] = [
  'providers_and_models',
  'skills_and_memory',
  'preferences',
  'standalone_sessions'
];

export const POCKET_DIRECT_NODE_ID = 'pocket-direct';
export const PLACEHOLDER_CLOUD_SERVER_URL = 'https://fugue-cloud.ravokitor.com';
export const DEFAULT_CLOUD_SERVER_URL: string =
  (typeof process !== 'undefined'
    ? (process.env.EXPO_PUBLIC_FUGUE_CLOUD_SERVER_URL ?? '')
    : ''
  )
    .trim()
    .replace(/\/+$/, '') || PLACEHOLDER_CLOUD_SERVER_URL;
export const GENERAL_WORKSPACE_PROJECT_ID = 'proj-general';
export const MOBILE_APP_VERSION = '0.10.0';
export const MAX_DIAGNOSTIC_LOG_ENTRIES = 100;

export type ThemeTint = 'graphite' | 'mist' | 'paper' | 'oled';
export type FontScalePreset = 'normal' | 'large';
export type WorkspaceRootState = 'onboarding' | 'ready_empty' | 'active_chat' | 'degraded';

export type VoiceEngineMode = 'auto' | 'system' | 'cloud';
export type VoiceTriggerMode = 'hold' | 'tap';
export type VoiceLanguageMode = 'system' | 'zh-CN' | 'en' | 'auto';
export type HapticsIntensity = 'off' | 'light' | 'medium' | 'strong';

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

export interface MobileReferencedPeerSnapshot {
  agentId: string;
  displayName: string;
  engineType: AgentEngineType;
  projectId?: string;
  projectName?: string;
  readOnly?: boolean;
}

export interface MobileMessageResponseVersion {
  id: string;
  text: string;
  thinking?: string;
  originEngineType?: MessageOriginEngineType;
  originModelId?: string;
  modelId?: string;
  engineLabel?: string;
  createdAt: number;
  durationMs?: number;
  thinkingDurationMs?: number;
  usage?: TokenUsage;
  failedDetail?: string;
}

export interface MobileSyncedResponseVersion {
  id: string;
  text: string;
  thinking?: string;
  engineType?: AgentEngineType;
  modelId?: string;
  createdAt: number;
}

export interface ExtendedSyncedConversationMessagePayload extends SyncedConversationMessagePayload {
  referencedPeers?: MobileReferencedPeerSnapshot[];
  peerOrigin?: PeerOriginMetadata;
  peerHandoff?: PeerHandoffMetadata;
  responseVersions?: MobileSyncedResponseVersion[];
}

export interface MobileChatMessage extends PersistedChatItem {
  originModelId?: string;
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
  referencedPeers?: MobileReferencedPeerSnapshot[];
  responseVersions?: MobileMessageResponseVersion[];
  activeVersionIndex?: number;
  retryStatusNotice?: 'cancelled';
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

export type DirectModelSpec = MobileDirectModelSpec;

export interface StandaloneMobileSession {
  sessionId: string;
  title: string;
  engineType?: AgentEngineType;
  modelId: string;
  reasoningEffort: ReasoningEffortLevel;
  messages: MobileChatMessage[];
  artifacts: MobileArtifactItem[];
  diffs?: MobileDiffEntry[];
  stateCard?: AnchoredStateCard;
  activePlan?: AgentPlanSnapshot;
  boundHostId?: string;
  boundProjectId?: string;
  boundAgentId?: string;
  executionMode?: 'host-relay' | 'pocket-direct';
  acpConfigOptions?: Record<string, string>;
  transcriptLoaded?: boolean;
  messageCount?: number;
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
}

export type UnifiedMobileConversation = StandaloneMobileSession;

export interface QueuedMobilePrompt {
  id: string;
  targetKey: string;
  prompt: string;
  attachments?: ChatImageAttachment[];
  fileAttachments?: ChatFileAttachment[];
  reasoningEffort?: ReasoningEffortLevel;
  swarmMode?: boolean;
  referencedPeerAgentIds?: string[];
  referencedPeers?: MobileReferencedPeerSnapshot[];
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
  apkSha256?: string;
  releaseUrl: string;
  releaseNotes?: string;
}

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
          { provider: ProviderFamily; dialect?: ProviderDialect; apiKey: string; baseUrl?: string }
        >;
      };
  providerKeys?: Record<
    string,
    { provider?: ProviderFamily; dialect?: ProviderDialect; apiKey: string; baseUrl?: string; updatedAt?: number }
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
  hapticsIntensity?: HapticsIntensity;
  voiceEngine?: VoiceEngineMode;
  voiceLanguage?: VoiceLanguageMode;
  voiceTriggerMode?: VoiceTriggerMode;
  pushNotifications?: { approvals: boolean; runCompleted: boolean; swarmAlerts: boolean };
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
