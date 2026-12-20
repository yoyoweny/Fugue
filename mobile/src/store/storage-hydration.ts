import type { CloudAuthSession } from '@fugue/protocol';
import { syncMobileDiagnosticsEnabled } from '../core/mobile-diagnostics';
import { DEFAULT_CLOUD_SERVER_URL, PLACEHOLDER_CLOUD_SERVER_URL } from '../core/mobile-types';
import { normalizeCloudServerUrl } from '../core/relay';
import { createInitialStandaloneSession } from './selectors';
import type {
  MobileStoreInternals,
  MobileStoreSnapshot,
  PendingOutboxEventIntent,
  PendingOutboxItemIntent
} from './types';

export const STORAGE_STATE_KEY = 'fugue.mobile.state.v080';
export const LEGACY_STORAGE_STATE_KEY = 'fugue.mobile.state.v070';
export const STORAGE_AUTH_KEY = 'fugue.mobile.session.v080';
export const LEGACY_STORAGE_AUTH_KEY = 'fugue.mobile.session.v070';

/**
 * Resolves a persisted cloud server URL against the build/store default URL, silently
 * upgrading legacy placeholder `'https://cloud.fugue.app'` entries whenever a real
 * cloud endpoint (`EXPO_PUBLIC_FUGUE_CLOUD_SERVER_URL` or explicit store default) is configured.
 */
export function resolveHydratedCloudServerUrl(
  persistedUrl: string | undefined,
  defaultUrl: string = DEFAULT_CLOUD_SERVER_URL
): string {
  const normalizedDefault = normalizeCloudServerUrl(defaultUrl);
  if (!persistedUrl || !persistedUrl.trim()) {
    return normalizedDefault;
  }
  const normalizedPersisted = normalizeCloudServerUrl(persistedUrl);
  if (
    normalizedPersisted === PLACEHOLDER_CLOUD_SERVER_URL &&
    normalizedDefault !== PLACEHOLDER_CLOUD_SERVER_URL
  ) {
    return normalizedDefault;
  }
  return normalizedPersisted;
}

export async function resetMobileLocalCache(store: MobileStoreInternals): Promise<void> {
  const now = store.nowFn();
  const freshSession = createInitialStandaloneSession(now);
  store.outboxItems.clear();
  store.outboxEvents.length = 0;
  store.seenSyncEventIds.clear();
  store.syncedLocalMessageIds.clear();
  store.updateSnapshot({
    hostWorkspaces: {},
    standaloneSessions: [freshSession],
    activeStandaloneSessionId: freshSession.sessionId,
    queuedPromptsByTarget: {},
    draftsByTargetKey: {},
    unreadCountByTarget: {},
    remoteGeneratingBySessionId: {},
    diagnosticLogs: [],
    syncCursorSeq: 0,
    pendingOutboxCount: 0,
    lastUiError: undefined,
    lastBannerError: undefined
  });
}

export async function hydrateMobileStoreFromStorage(store: MobileStoreInternals): Promise<void> {
  try {
    const rawState =
      (await store.storage.getItem(STORAGE_STATE_KEY)) ??
      (await store.storage.getItem(LEGACY_STORAGE_STATE_KEY));
    const rawAuth =
      (await store.storage.getItem(STORAGE_AUTH_KEY)) ??
      (await store.storage.getItem(LEGACY_STORAGE_AUTH_KEY));
    const patch: Partial<MobileStoreSnapshot> = {};

    if (rawState) {
      const parsed = JSON.parse(rawState) as Partial<MobileStoreSnapshot> & {
        outboxItems?: PendingOutboxItemIntent[];
        outboxEvents?: PendingOutboxEventIntent[];
      };
      if (typeof parsed.onboardingDismissed === 'boolean') {
        patch.onboardingDismissed = parsed.onboardingDismissed;
      }
      if (parsed.themePreference) patch.themePreference = parsed.themePreference;
      if (parsed.themeTint) patch.themeTint = parsed.themeTint;
      if (parsed.fontScalePreset) patch.fontScalePreset = parsed.fontScalePreset;
      if (typeof parsed.compactMode === 'boolean') patch.compactMode = parsed.compactMode;
      if (parsed.localePreference) patch.localePreference = parsed.localePreference;
      if (typeof parsed.hapticsEnabled === 'boolean') patch.hapticsEnabled = parsed.hapticsEnabled;
      if (parsed.hapticsIntensity) {
        patch.hapticsIntensity = parsed.hapticsIntensity;
        patch.hapticsEnabled = parsed.hapticsIntensity !== 'off';
      } else if (typeof parsed.hapticsEnabled === 'boolean') {
        patch.hapticsIntensity = parsed.hapticsEnabled ? 'medium' : 'off';
      }
      if (parsed.voiceEngine) patch.voiceEngine = parsed.voiceEngine;
      if (parsed.voiceLanguage) patch.voiceLanguage = parsed.voiceLanguage;
      if (parsed.voiceTriggerMode) patch.voiceTriggerMode = parsed.voiceTriggerMode;
      if (parsed.pushNotifications) patch.pushNotifications = parsed.pushNotifications;
      if (typeof parsed.anonymousDiagnosticsEnabled === 'boolean') {
        patch.anonymousDiagnosticsEnabled = parsed.anonymousDiagnosticsEnabled;
      }
      if (parsed.serverUrl) {
        patch.serverUrl = resolveHydratedCloudServerUrl(parsed.serverUrl, store.defaultServerUrl);
        store.cloudApi.setServerUrl(patch.serverUrl);
      }
      if (parsed.directCredentials) patch.directCredentials = parsed.directCredentials;
      if (Array.isArray(parsed.directModels) && parsed.directModels.length > 0) {
        patch.directModels = parsed.directModels;
      }
      if (Array.isArray(parsed.standaloneSessions) && parsed.standaloneSessions.length > 0) {
        patch.standaloneSessions = parsed.standaloneSessions;
        patch.activeStandaloneSessionId =
          parsed.activeStandaloneSessionId ?? parsed.standaloneSessions[0]!.sessionId;
      }
      if (Array.isArray(parsed.lanHosts)) patch.lanHosts = parsed.lanHosts;
      if (Array.isArray(parsed.globalSkills)) patch.globalSkills = parsed.globalSkills;
      if (typeof parsed.globalMemory === 'string') patch.globalMemory = parsed.globalMemory;
      if (typeof parsed.globalMemoryUpdatedAt === 'number') {
        patch.globalMemoryUpdatedAt = parsed.globalMemoryUpdatedAt;
      }
      if (parsed.draftsByTargetKey) patch.draftsByTargetKey = parsed.draftsByTargetKey;
      if (parsed.domainRevisions) patch.domainRevisions = parsed.domainRevisions;
      if (typeof parsed.clockOffsetMs === 'number' && Number.isFinite(parsed.clockOffsetMs)) {
        patch.clockOffsetMs = parsed.clockOffsetMs;
      }
      if (typeof parsed.syncCursorSeq === 'number' && Number.isFinite(parsed.syncCursorSeq)) {
        patch.syncCursorSeq = parsed.syncCursorSeq;
      }
      if (parsed.itemTimestamps && typeof parsed.itemTimestamps === 'object') {
        patch.itemTimestamps = parsed.itemTimestamps;
      }
      if (parsed.kdfSaltBase64) patch.kdfSaltBase64 = parsed.kdfSaltBase64;
      if (parsed.keyFingerprint) patch.keyFingerprint = parsed.keyFingerprint;
      if (parsed.lastSyncedAt) patch.lastSyncedAt = parsed.lastSyncedAt;

      if (Array.isArray(parsed.outboxItems)) {
        for (const item of parsed.outboxItems) {
          if (item?.itemKind && item?.itemKey) {
            store.outboxItems.set(`${item.itemKind}:${item.itemKey}`, item);
          }
        }
      }
      if (Array.isArray(parsed.outboxEvents)) {
        for (const ev of parsed.outboxEvents) {
          if (ev?.eventId && ev?.conversationId) {
            store.outboxEvents.push(ev);
          }
        }
      }
    }

    if (rawAuth) {
      const session = JSON.parse(rawAuth) as CloudAuthSession;
      if (session?.accessToken && session?.user?.userId) {
        const upgradedSessionServerUrl = resolveHydratedCloudServerUrl(
          session.serverUrl || patch.serverUrl || store.snapshot.serverUrl,
          store.defaultServerUrl
        );
        patch.authSession = { ...session, serverUrl: upgradedSessionServerUrl };
        patch.serverUrl = upgradedSessionServerUrl;
        store.cloudApi.setServerUrl(upgradedSessionServerUrl);
      }
    }

    if (patch.lanHosts) {
      patch.hostDevices = store.buildCombinedHostDevices(store.cloudRelayDevices, patch.lanHosts);
    }

    if (Object.keys(patch).length > 0) {
      store.updateSnapshot(patch, false);
    }

    if (store.snapshot.authSession) {
      store.relayClient.connect(store.snapshot.serverUrl, store.snapshot.authSession.accessToken);
    }
  } catch {
    // Keep clean default state if persisted JSON is unreadable.
  } finally {
    syncMobileDiagnosticsEnabled(store.snapshot.anonymousDiagnosticsEnabled);
  }
}

export async function persistMobileStoreToStorage(store: MobileStoreInternals): Promise<void> {
  try {
    const s = store.snapshot;
    const serializable = {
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
      serverUrl: s.serverUrl,
      directCredentials: s.directCredentials,
      directModels: s.directModels,
      standaloneSessions: s.standaloneSessions,
      activeStandaloneSessionId: s.activeStandaloneSessionId,
      lanHosts: s.lanHosts,
      globalSkills: s.globalSkills,
      globalMemory: s.globalMemory,
      globalMemoryUpdatedAt: s.globalMemoryUpdatedAt,
      draftsByTargetKey: s.draftsByTargetKey,
      domainRevisions: s.domainRevisions,
      clockOffsetMs: s.clockOffsetMs,
      syncCursorSeq: s.syncCursorSeq,
      itemTimestamps: s.itemTimestamps,
      outboxItems: Array.from(store.outboxItems.values()),
      outboxEvents: store.outboxEvents,
      kdfSaltBase64: s.kdfSaltBase64,
      keyFingerprint: s.keyFingerprint,
      lastSyncedAt: s.lastSyncedAt
    };
    await store.storage.setItem(STORAGE_STATE_KEY, JSON.stringify(serializable));
    if (s.authSession) {
      await store.storage.setItem(STORAGE_AUTH_KEY, JSON.stringify(s.authSession));
    } else {
      await store.storage.removeItem(STORAGE_AUTH_KEY);
    }
  } catch {
    // Best-effort storage write.
  }
}
