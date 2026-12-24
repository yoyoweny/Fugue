import { DEFAULT_CLOUD_SERVER_URL, PLACEHOLDER_CLOUD_SERVER_URL } from '../core/mobile-types';
import { normalizeCloudServerUrl } from '../core/relay';
import type { PersistedSyncMetaDoc } from './storage-migration';
import type { PersistedMobileSecrets } from './storage-secrets';
import type { MobileStoreInternals, MobileStoreSnapshot } from './types';

/** Resolves stored cloud server URL while upgrading placeholder defaults cleanly. */
export function resolveHydratedCloudServerUrl(
  persistedUrl: string | undefined,
  defaultUrl: string = DEFAULT_CLOUD_SERVER_URL
): string {
  const normalizedDefault = normalizeCloudServerUrl(defaultUrl);
  if (!persistedUrl || !persistedUrl.trim()) return normalizedDefault;
  const normalizedPersisted = normalizeCloudServerUrl(persistedUrl);
  if (normalizedPersisted === PLACEHOLDER_CLOUD_SERVER_URL && normalizedDefault !== PLACEHOLDER_CLOUD_SERVER_URL) {
    return normalizedDefault;
  }
  return normalizedPersisted;
}

/** Parses persisted JSON safely without propagating corrupt-storage exceptions. */
export function safeParseStoredJson<T>(
  raw: string | null | undefined,
  label: string,
  store?: MobileStoreInternals
): T | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    store?.recordLog(
      'sync',
      'warn',
      `Skipped corrupted JSON for ${label}`,
      err instanceof Error ? err.message : String(err)
    );
    return null;
  }
}

/** Populates the hydration store snapshot patch and outbox/secret caches from persisted metadata. */
export function applyMetaAndSecretsToPatch(
  store: MobileStoreInternals,
  meta: PersistedSyncMetaDoc | null,
  secrets: PersistedMobileSecrets | null,
  patch: Partial<MobileStoreSnapshot>,
  options?: { allowE2eeRestore?: boolean }
): void {
  if (meta) {
    if (typeof meta.onboardingDismissed === 'boolean') patch.onboardingDismissed = meta.onboardingDismissed;
    if (meta.themePreference) patch.themePreference = meta.themePreference;
    if (meta.themeTint) patch.themeTint = meta.themeTint;
    if (meta.fontScalePreset) patch.fontScalePreset = meta.fontScalePreset;
    if (typeof meta.compactMode === 'boolean') patch.compactMode = meta.compactMode;
    if (meta.localePreference) patch.localePreference = meta.localePreference;
    if (typeof meta.hapticsEnabled === 'boolean') patch.hapticsEnabled = meta.hapticsEnabled;
    if (meta.hapticsIntensity) {
      patch.hapticsIntensity = meta.hapticsIntensity;
      patch.hapticsEnabled = meta.hapticsIntensity !== 'off';
    } else if (typeof meta.hapticsEnabled === 'boolean') {
      patch.hapticsIntensity = meta.hapticsEnabled ? 'medium' : 'off';
    }
    if (meta.voiceEngine) patch.voiceEngine = meta.voiceEngine;
    if (meta.voiceLanguage) patch.voiceLanguage = meta.voiceLanguage;
    if (meta.voiceTriggerMode) patch.voiceTriggerMode = meta.voiceTriggerMode;
    if (meta.pushNotifications) patch.pushNotifications = meta.pushNotifications;
    if (typeof meta.anonymousDiagnosticsEnabled === 'boolean') patch.anonymousDiagnosticsEnabled = meta.anonymousDiagnosticsEnabled;
    if (typeof meta.shareCrossEngineMemory === 'boolean') patch.shareCrossEngineMemory = meta.shareCrossEngineMemory;
    if (typeof meta.allowPeerAgentCollaboration === 'boolean') {
      patch.allowPeerAgentCollaboration = meta.allowPeerAgentCollaboration;
    }
    if (meta.syncedGeneralPreferences && typeof meta.syncedGeneralPreferences === 'object') {
      patch.syncedGeneralPreferences = meta.syncedGeneralPreferences;
      if (typeof meta.syncedGeneralPreferences.shareCrossEngineMemory === 'boolean') {
        patch.shareCrossEngineMemory = meta.syncedGeneralPreferences.shareCrossEngineMemory;
      }
      if (typeof meta.syncedGeneralPreferences.allowPeerAgentCollaboration === 'boolean') {
        patch.allowPeerAgentCollaboration = meta.syncedGeneralPreferences.allowPeerAgentCollaboration;
      }
    }
    if (meta.serverUrl) {
      patch.serverUrl = resolveHydratedCloudServerUrl(meta.serverUrl, store.defaultServerUrl);
      store.cloudApi.setServerUrl(patch.serverUrl);
    }
    if (Array.isArray(meta.directModels) && meta.directModels.length > 0) patch.directModels = meta.directModels;
    if (Array.isArray(meta.lanHosts)) {
      patch.lanHosts = meta.lanHosts.map((host) => ({ ...host, token: secrets?.lanHostTokens?.[host.deviceId] ?? host.token ?? '' }));
    }
    if (Array.isArray(meta.globalSkills)) patch.globalSkills = meta.globalSkills;
    if (typeof meta.globalMemory === 'string') patch.globalMemory = meta.globalMemory;
    if (typeof meta.globalMemoryUpdatedAt === 'number') patch.globalMemoryUpdatedAt = meta.globalMemoryUpdatedAt;
    if (meta.draftsByTargetKey) patch.draftsByTargetKey = meta.draftsByTargetKey;
    if (meta.domainRevisions) patch.domainRevisions = meta.domainRevisions;
    if (typeof meta.clockOffsetMs === 'number' && Number.isFinite(meta.clockOffsetMs)) patch.clockOffsetMs = meta.clockOffsetMs;
    if (typeof meta.syncCursorSeq === 'number' && Number.isFinite(meta.syncCursorSeq)) patch.syncCursorSeq = meta.syncCursorSeq;
    if (meta.itemTimestamps && typeof meta.itemTimestamps === 'object') patch.itemTimestamps = meta.itemTimestamps;
    if (meta.lastSyncedAt) patch.lastSyncedAt = meta.lastSyncedAt;

    for (const item of meta.outboxItems ?? []) {
      if (item?.itemKind && item.itemKind !== 'provider' && item?.itemKey) store.outboxItems.set(`${item.itemKind}:${item.itemKey}`, item);
    }
    for (const ev of meta.outboxEvents ?? []) {
      if (ev?.eventId && ev?.conversationId) store.outboxEvents.push(ev);
    }
    for (const id of meta.seenSyncEventIds ?? []) { if (typeof id === 'string' && id) store.seenSyncEventIds.add(id); }
    for (const id of meta.syncedLocalMessageIds ?? []) { if (typeof id === 'string' && id) store.syncedLocalMessageIds.add(id); }
  }

  if (secrets) {
    if (secrets.directCredentials) patch.directCredentials = secrets.directCredentials;
    for (const item of secrets.pendingProviderOutboxItems ?? []) {
      if (item?.itemKind === 'provider' && item?.itemKey) store.outboxItems.set(`${item.itemKind}:${item.itemKey}`, item);
    }
    if (typeof secrets.lastAccountUserId === 'string' && secrets.lastAccountUserId) store.lastAccountUserId = secrets.lastAccountUserId;
    if (options?.allowE2eeRestore) {
      if (secrets.kdfSaltBase64) patch.kdfSaltBase64 = secrets.kdfSaltBase64;
      if (secrets.keyFingerprint) patch.keyFingerprint = secrets.keyFingerprint;
      if (typeof secrets.e2eePassphrase === 'string' && secrets.e2eePassphrase.length > 0) {
        store.e2eePassphrase = secrets.e2eePassphrase;
      }
    }
  }
}
