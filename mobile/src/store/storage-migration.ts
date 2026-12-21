import type {
  AgentEngineType,
  AgentPlanSnapshot,
  AnchoredStateCard,
  CloudSyncDomain,
  GeneralUserPreferences,
  ReasoningEffortLevel
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  type DirectVendorSlotId,
  type FontScalePreset,
  type HapticsIntensity,
  type LanHostRecord,
  type MobileArtifactItem,
  type MobileChatMessage,
  type MobileDiffEntry,
  type MobileDirectCredential,
  type MobileDirectModelSpec,
  type StandaloneMobileSession,
  type SyncedSkillEntry,
  type ThemeTint,
  type VoiceEngineMode,
  type VoiceLanguageMode,
  type VoiceTriggerMode
} from '../core/mobile-types';
import { createEmptyHostCache, rebuildSessionArtifacts } from './selectors';
import type {
  HostNodeWorkspaceCache,
  LwwItemTimestampEntry,
  MobileDocumentStore,
  MobileNotificationPreferences,
  MobileStoreSnapshot,
  PendingOutboxEventIntent,
  PendingOutboxItemIntent
} from './types';

export const STORAGE_STATE_KEY = 'fugue.mobile.state.v080';
export const LEGACY_STORAGE_STATE_KEY = 'fugue.mobile.state.v070';
export const STORAGE_AUTH_KEY = 'fugue.mobile.session.v080';
export const LEGACY_STORAGE_AUTH_KEY = 'fugue.mobile.session.v070';
export const STORAGE_SECRETS_KEY = 'fugue.mobile.secrets.v090';

export const DOC_INDEX_META_PATH = 'index/sync-meta.json';
export const DOC_INDEX_CONVERSATIONS_PATH = 'index/conversations.json';
export const DOC_INDEX_DELETED_PATH = 'index/deleted-conversations.json';

export const MAX_PERSISTED_SYNC_IDS = 4_000;

export interface PersistedMobileSecrets {
  directCredentials?: Partial<Record<DirectVendorSlotId, MobileDirectCredential>>;
  kdfSaltBase64?: string;
  keyFingerprint?: string;
  e2eePassphrase?: string;
}

export interface PersistedSyncMetaDoc {
  onboardingDismissed?: boolean;
  themePreference?: 'system' | 'dark' | 'light';
  themeTint?: ThemeTint;
  fontScalePreset?: FontScalePreset;
  compactMode?: boolean;
  localePreference?: 'system' | 'zh-CN' | 'en';
  hapticsEnabled?: boolean;
  hapticsIntensity?: HapticsIntensity;
  voiceEngine?: VoiceEngineMode;
  voiceLanguage?: VoiceLanguageMode;
  voiceTriggerMode?: VoiceTriggerMode;
  pushNotifications?: MobileNotificationPreferences;
  anonymousDiagnosticsEnabled?: boolean;
  shareCrossEngineMemory?: boolean;
  syncedGeneralPreferences?: Partial<GeneralUserPreferences>;
  serverUrl?: string;
  directModels?: MobileDirectModelSpec[];
  lanHosts?: LanHostRecord[];
  globalSkills?: SyncedSkillEntry[];
  globalMemory?: string;
  globalMemoryUpdatedAt?: number;
  draftsByTargetKey?: Record<string, string>;
  domainRevisions?: Partial<Record<CloudSyncDomain, number>>;
  clockOffsetMs?: number;
  syncCursorSeq?: number;
  itemTimestamps?: Record<string, LwwItemTimestampEntry>;
  outboxItems?: PendingOutboxItemIntent[];
  outboxEvents?: PendingOutboxEventIntent[];
  seenSyncEventIds?: string[];
  syncedLocalMessageIds?: string[];
  lastSyncedAt?: number;
}

export interface PersistedConversationIndexEntry {
  sessionId: string;
  title: string;
  engineType?: AgentEngineType;
  modelId: string;
  reasoningEffort: ReasoningEffortLevel;
  boundHostId?: string;
  boundProjectId?: string;
  boundAgentId?: string;
  executionMode?: 'host-relay' | 'pocket-direct';
  acpConfigOptions?: Record<string, string>;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
}

export interface PersistedConversationsIndexDoc {
  activeStandaloneSessionId?: string;
  selectedNodeId?: string;
  conversations: PersistedConversationIndexEntry[];
}

export interface PersistedDeletedConversationsDoc {
  deletedConversationIds: string[];
}

export interface PersistedConversationMessagesDoc {
  messages: MobileChatMessage[];
  artifacts?: MobileArtifactItem[];
  diffs?: MobileDiffEntry[];
}

export function encodeSafeConversationSegment(conversationId: string): string {
  const trimmed = conversationId.trim();
  if (/^[A-Za-z0-9_-]{1,96}$/.test(trimmed)) {
    return trimmed;
  }
  const encoded = encodeURIComponent(trimmed).replace(/[^A-Za-z0-9_-]/g, (ch) =>
    `_${ch.charCodeAt(0).toString(16)}`
  );
  return `enc_${encoded.slice(0, 120)}`;
}

export function conversationDirPath(conversationId: string): string {
  return `conversations/${encodeSafeConversationSegment(conversationId)}`;
}

export function conversationMessagesPath(conversationId: string): string {
  return `${conversationDirPath(conversationId)}/messages.json`;
}

export function conversationStateCardPath(conversationId: string): string {
  return `${conversationDirPath(conversationId)}/state-card.json`;
}

export function conversationPlanPath(conversationId: string): string {
  return `${conversationDirPath(conversationId)}/plan.json`;
}

export function toConversationIndexEntry(
  s: StandaloneMobileSession
): PersistedConversationIndexEntry {
  return {
    sessionId: s.sessionId,
    title: s.title,
    ...(s.engineType ? { engineType: s.engineType } : {}),
    modelId: s.modelId,
    reasoningEffort: s.reasoningEffort,
    ...(s.boundHostId ? { boundHostId: s.boundHostId } : {}),
    ...(s.boundProjectId ? { boundProjectId: s.boundProjectId } : {}),
    ...(s.boundAgentId ? { boundAgentId: s.boundAgentId } : {}),
    ...(s.executionMode ? { executionMode: s.executionMode } : {}),
    ...(s.acpConfigOptions ? { acpConfigOptions: s.acpConfigOptions } : {}),
    messageCount: s.transcriptLoaded === false ? (s.messageCount ?? s.messages.length) : s.messages.length,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    ...(s.archivedAt !== undefined ? { archivedAt: s.archivedAt } : {})
  };
}

export async function writeConversationArtifactsToDocs(
  documentStore: MobileDocumentStore,
  session: StandaloneMobileSession
): Promise<void> {
  const artifacts =
    session.artifacts.length > 0 ? session.artifacts : rebuildSessionArtifacts(session.messages);
  const messagesDoc: PersistedConversationMessagesDoc = {
    messages: session.messages,
    artifacts,
    ...(session.diffs && session.diffs.length > 0 ? { diffs: session.diffs } : {})
  };
  await documentStore.writeJson(conversationMessagesPath(session.sessionId), messagesDoc);
  if (session.stateCard) {
    await documentStore.writeJson(conversationStateCardPath(session.sessionId), session.stateCard);
  }
  if (session.activePlan && session.activePlan.steps.length > 0) {
    await documentStore.writeJson(conversationPlanPath(session.sessionId), session.activePlan);
  } else {
    await documentStore.deletePath(conversationPlanPath(session.sessionId));
  }
}

export async function migrateLegacyStateBlob(
  documentStore: MobileDocumentStore,
  rawState: string
): Promise<{
  meta: PersistedSyncMetaDoc;
  conversationsDoc: PersistedConversationsIndexDoc;
  secrets: PersistedMobileSecrets;
  deletedIds: string[];
}> {
  const parsed = JSON.parse(rawState) as Partial<MobileStoreSnapshot> & {
    outboxItems?: PendingOutboxItemIntent[];
    outboxEvents?: PendingOutboxEventIntent[];
    seenSyncEventIds?: string[];
    syncedLocalMessageIds?: string[];
    e2eePassphrase?: string;
  };

  const sessions = Array.isArray(parsed.standaloneSessions) ? parsed.standaloneSessions : [];
  const deletedIds = Array.isArray(parsed.deletedConversationIds)
    ? parsed.deletedConversationIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];

  for (const session of sessions) {
    if (session?.sessionId) {
      await writeConversationArtifactsToDocs(documentStore, session);
    }
  }

  const meta: PersistedSyncMetaDoc = {
    ...(typeof parsed.onboardingDismissed === 'boolean'
      ? { onboardingDismissed: parsed.onboardingDismissed }
      : {}),
    ...(parsed.themePreference ? { themePreference: parsed.themePreference } : {}),
    ...(parsed.themeTint ? { themeTint: parsed.themeTint } : {}),
    ...(parsed.fontScalePreset ? { fontScalePreset: parsed.fontScalePreset } : {}),
    ...(typeof parsed.compactMode === 'boolean' ? { compactMode: parsed.compactMode } : {}),
    ...(parsed.localePreference ? { localePreference: parsed.localePreference } : {}),
    ...(typeof parsed.hapticsEnabled === 'boolean' ? { hapticsEnabled: parsed.hapticsEnabled } : {}),
    ...(parsed.hapticsIntensity ? { hapticsIntensity: parsed.hapticsIntensity } : {}),
    ...(parsed.voiceEngine ? { voiceEngine: parsed.voiceEngine } : {}),
    ...(parsed.voiceLanguage ? { voiceLanguage: parsed.voiceLanguage } : {}),
    ...(parsed.voiceTriggerMode ? { voiceTriggerMode: parsed.voiceTriggerMode } : {}),
    ...(parsed.pushNotifications ? { pushNotifications: parsed.pushNotifications } : {}),
    ...(typeof parsed.anonymousDiagnosticsEnabled === 'boolean'
      ? { anonymousDiagnosticsEnabled: parsed.anonymousDiagnosticsEnabled }
      : {}),
    ...(typeof parsed.shareCrossEngineMemory === 'boolean'
      ? { shareCrossEngineMemory: parsed.shareCrossEngineMemory }
      : {}),
    ...(parsed.syncedGeneralPreferences ? { syncedGeneralPreferences: parsed.syncedGeneralPreferences } : {}),
    ...(parsed.serverUrl ? { serverUrl: parsed.serverUrl } : {}),
    ...(parsed.directModels ? { directModels: parsed.directModels } : {}),
    ...(parsed.lanHosts ? { lanHosts: parsed.lanHosts } : {}),
    ...(parsed.globalSkills ? { globalSkills: parsed.globalSkills } : {}),
    ...(typeof parsed.globalMemory === 'string' ? { globalMemory: parsed.globalMemory } : {}),
    ...(typeof parsed.globalMemoryUpdatedAt === 'number'
      ? { globalMemoryUpdatedAt: parsed.globalMemoryUpdatedAt }
      : {}),
    ...(parsed.draftsByTargetKey ? { draftsByTargetKey: parsed.draftsByTargetKey } : {}),
    ...(parsed.domainRevisions ? { domainRevisions: parsed.domainRevisions } : {}),
    ...(typeof parsed.clockOffsetMs === 'number' ? { clockOffsetMs: parsed.clockOffsetMs } : {}),
    ...(typeof parsed.syncCursorSeq === 'number' ? { syncCursorSeq: parsed.syncCursorSeq } : {}),
    ...(parsed.itemTimestamps ? { itemTimestamps: parsed.itemTimestamps } : {}),
    ...(Array.isArray(parsed.outboxItems) ? { outboxItems: parsed.outboxItems } : {}),
    ...(Array.isArray(parsed.outboxEvents) ? { outboxEvents: parsed.outboxEvents } : {}),
    ...(Array.isArray(parsed.seenSyncEventIds) ? { seenSyncEventIds: parsed.seenSyncEventIds } : {}),
    ...(Array.isArray(parsed.syncedLocalMessageIds)
      ? { syncedLocalMessageIds: parsed.syncedLocalMessageIds }
      : {}),
    ...(typeof parsed.lastSyncedAt === 'number' ? { lastSyncedAt: parsed.lastSyncedAt } : {})
  };

  const conversationsDoc: PersistedConversationsIndexDoc = {
    ...(parsed.activeStandaloneSessionId
      ? { activeStandaloneSessionId: parsed.activeStandaloneSessionId }
      : {}),
    ...(parsed.selectedNodeId ? { selectedNodeId: parsed.selectedNodeId } : {}),
    conversations: sessions.map(toConversationIndexEntry)
  };

  const secrets: PersistedMobileSecrets = {
    ...(parsed.directCredentials ? { directCredentials: parsed.directCredentials } : {}),
    ...(parsed.kdfSaltBase64 ? { kdfSaltBase64: parsed.kdfSaltBase64 } : {}),
    ...(parsed.keyFingerprint ? { keyFingerprint: parsed.keyFingerprint } : {}),
    ...(parsed.e2eePassphrase ? { e2eePassphrase: parsed.e2eePassphrase } : {})
  };

  await documentStore.writeJson(DOC_INDEX_META_PATH, meta);
  await documentStore.writeJson(DOC_INDEX_CONVERSATIONS_PATH, conversationsDoc);
  await documentStore.writeJson(DOC_INDEX_DELETED_PATH, {
    deletedConversationIds: deletedIds
  } satisfies PersistedDeletedConversationsDoc);

  return { meta, conversationsDoc, secrets, deletedIds };
}

export async function readConversationDocBundle(
  documentStore: MobileDocumentStore,
  conversationId: string
): Promise<{
  messagesDoc: PersistedConversationMessagesDoc | null;
  stateCard: AnchoredStateCard | null;
  activePlan: AgentPlanSnapshot | null;
}> {
  const [messagesDoc, stateCard, activePlan] = await Promise.all([
    documentStore.readJson<PersistedConversationMessagesDoc>(
      conversationMessagesPath(conversationId)
    ),
    documentStore.readJson<AnchoredStateCard>(conversationStateCardPath(conversationId)),
    documentStore.readJson<AgentPlanSnapshot>(conversationPlanPath(conversationId))
  ]);
  return { messagesDoc, stateCard, activePlan };
}

export function buildMetaDocFromSnapshot(
  s: MobileStoreSnapshot,
  storeExtra: {
    outboxItems: PendingOutboxItemIntent[];
    outboxEvents: PendingOutboxEventIntent[];
    seenSyncEventIds: string[];
    syncedLocalMessageIds: string[];
  }
): PersistedSyncMetaDoc {
  return {
    onboardingDismissed: s.onboardingDismissed,
    themePreference: s.themePreference,
    themeTint: s.themeTint,
    fontScalePreset: s.fontScalePreset,
    compactMode: s.compactMode,
    localePreference: s.localePreference,
    hapticsEnabled: s.hapticsEnabled,
    hapticsIntensity: s.hapticsIntensity,
    voiceEngine: s.voiceEngine,
    voiceLanguage: s.voiceLanguage,
    voiceTriggerMode: s.voiceTriggerMode,
    pushNotifications: s.pushNotifications,
    anonymousDiagnosticsEnabled: s.anonymousDiagnosticsEnabled,
    shareCrossEngineMemory: s.shareCrossEngineMemory,
    syncedGeneralPreferences: s.syncedGeneralPreferences,
    serverUrl: s.serverUrl,
    directModels: s.directModels,
    lanHosts: s.lanHosts,
    globalSkills: s.globalSkills,
    globalMemory: s.globalMemory,
    globalMemoryUpdatedAt: s.globalMemoryUpdatedAt,
    draftsByTargetKey: s.draftsByTargetKey,
    domainRevisions: s.domainRevisions,
    clockOffsetMs: s.clockOffsetMs,
    syncCursorSeq: s.syncCursorSeq,
    itemTimestamps: s.itemTimestamps,
    outboxItems: storeExtra.outboxItems,
    outboxEvents: storeExtra.outboxEvents,
    seenSyncEventIds: storeExtra.seenSyncEventIds,
    syncedLocalMessageIds: storeExtra.syncedLocalMessageIds,
    lastSyncedAt: s.lastSyncedAt
  };
}

export function buildSeededHostWorkspaceForSession(
  hostId: string,
  session: StandaloneMobileSession
): HostNodeWorkspaceCache {
  const projId = session.boundProjectId ?? GENERAL_WORKSPACE_PROJECT_ID;
  const agId = session.boundAgentId ?? session.sessionId;
  const seeded = createEmptyHostCache(hostId);
  seeded.selectedProjectId = projId;
  seeded.selectedAgentId = agId;
  seeded.projects = [{ projectId: projId, name: projId, workspaceRoot: '', createdAt: session.createdAt }];
  seeded.agentsByProject = {
    [projId]: [{
      agentId: agId,
      projectId: projId,
      displayName: session.title,
      engineType: session.engineType ?? 'native',
      modelId: session.modelId,
      isolationMode: 'shared_tree',
      reasoningEffort: session.reasoningEffort,
      lifecycleState: 'WAITING',
      createdAt: session.createdAt
    }]
  };
  seeded.messagesByAgent = { [agId]: session.messages };
  seeded.artifactsByAgent = { [agId]: session.artifacts };
  if (session.diffs) seeded.diffsByAgent = { [agId]: session.diffs };
  if (session.activePlan) seeded.activePlanByAgent = { [agId]: session.activePlan };
  return seeded;
}


