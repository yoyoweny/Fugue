import { syncMobileDiagnosticsEnabled } from '../core/mobile-diagnostics';
import { redactDiagnosticText } from '../core/mobile-helpers';
import {
  MAX_DIAGNOSTIC_LOG_ENTRIES,
  MOBILE_APP_VERSION,
  POCKET_DIRECT_NODE_ID,
  type DiagnosticLogCategory,
  type DiagnosticLogEntry,
  type DiagnosticLogLevel,
  type HapticsIntensity,
  type SyncedPreferenceItemPayload,
  type WorkspaceRootState
} from '../core/mobile-types';
import { normalizeCloudServerUrl } from '../core/relay';
import { generateShortId } from './selectors';
import type { MobilePreferencesPatch, MobileStoreInternals } from './types';

export function resolveMobileWorkspaceRootState(store: MobileStoreInternals): WorkspaceRootState {
  const { snapshot } = store;
  const { selectedNodeId } = snapshot;

  if (selectedNodeId === POCKET_DIRECT_NODE_ID) {
    const hasDirectKey = Object.values(snapshot.directCredentials).some((cred) =>
      Boolean(cred?.apiKey?.trim())
    );
    const hasPairedHost = snapshot.hostDevices.length > 0 || snapshot.lanHosts.length > 0;
    const activeSession = store.getActiveStandaloneSession();
    const messageCount = activeSession?.messages.length ?? 0;

    if (!hasDirectKey && !hasPairedHost && messageCount === 0 && !snapshot.onboardingDismissed) {
      return 'onboarding';
    }
    return messageCount > 0 ? 'active_chat' : 'ready_empty';
  }

  const lanHost = snapshot.lanHosts.find((h) => h.deviceId === selectedNodeId);
  if (lanHost) {
    if (!lanHost.online) return 'degraded';
  } else {
    const cloudHost = snapshot.hostDevices.find((h) => h.deviceId === selectedNodeId);
    if (snapshot.relayState !== 'connected' || (cloudHost !== undefined && !cloudHost.online)) {
      return 'degraded';
    }
  }

  const cache = snapshot.hostWorkspaces[selectedNodeId];
  const selectedAgentId = cache?.selectedAgentId;
  const remoteMsgCount = selectedAgentId ? (cache?.messagesByAgent[selectedAgentId]?.length ?? 0) : 0;

  return remoteMsgCount > 0 ? 'active_chat' : 'ready_empty';
}

export function createRedactedDiagnosticEntry(
  nowFn: () => number,
  category: DiagnosticLogCategory,
  level: DiagnosticLogLevel,
  summary: string,
  detail?: string
): DiagnosticLogEntry {
  const cleanSummary = redactDiagnosticText(summary);
  const cleanDetail = detail ? redactDiagnosticText(detail) : undefined;
  return {
    id: generateShortId('log'),
    timestamp: nowFn(),
    category,
    level,
    summary: cleanSummary,
    ...(cleanDetail ? { detail: cleanDetail } : {})
  };
}

export function appendStoreDiagnosticLog(
  store: MobileStoreInternals,
  entry: {
    category: DiagnosticLogCategory;
    level: DiagnosticLogLevel;
    summary: string;
    detail?: string;
  }
): DiagnosticLogEntry {
  const cleanEntry = createRedactedDiagnosticEntry(
    store.nowFn,
    entry.category,
    entry.level,
    entry.summary,
    entry.detail
  );
  const nextLogs = [...store.snapshot.diagnosticLogs, cleanEntry].slice(-MAX_DIAGNOSTIC_LOG_ENTRIES);
  store.updateSnapshot({ diagnosticLogs: nextLogs }, false);
  return cleanEntry;
}

export function exportStoreDiagnosticsReport(store: MobileStoreInternals): string {
  const { snapshot } = store;
  const report = {
    app: 'Fugue Go',
    version: MOBILE_APP_VERSION,
    exportedAt: store.nowFn(),
    platform: snapshot.platform,
    deviceId: snapshot.deviceId,
    relayState: snapshot.relayState,
    e2eeUnlocked: snapshot.e2eeUnlocked,
    clockOffsetMs: snapshot.clockOffsetMs,
    syncCursorSeq: snapshot.syncCursorSeq,
    pendingOutboxCount: snapshot.pendingOutboxCount,
    onlineHostCount: snapshot.hostDevices.filter((d) => d.online).length,
    lanHostCount: snapshot.lanHosts.length,
    logs: snapshot.diagnosticLogs
  };
  return redactDiagnosticText(JSON.stringify(report, null, 2));
}

export function applyStorePreferences(
  store: MobileStoreInternals,
  patch: MobilePreferencesPatch
): void {
  const ts = store.calibratedNowMs();
  const nextPush = patch.pushNotifications
    ? { ...store.snapshot.pushNotifications, ...patch.pushNotifications }
    : undefined;

  let resolvedHapticsEnabled: boolean | undefined = patch.hapticsEnabled;
  let resolvedHapticsIntensity: HapticsIntensity | undefined = patch.hapticsIntensity;

  if (patch.hapticsIntensity !== undefined) {
    resolvedHapticsIntensity = patch.hapticsIntensity;
    resolvedHapticsEnabled = patch.hapticsIntensity !== 'off';
  } else if (typeof patch.hapticsEnabled === 'boolean') {
    resolvedHapticsEnabled = patch.hapticsEnabled;
    if (!patch.hapticsEnabled) {
      resolvedHapticsIntensity = 'off';
    } else if (store.snapshot.hapticsIntensity === 'off') {
      resolvedHapticsIntensity = 'medium';
    }
  }

  const enqueuePref = (key: string, value: unknown): void => {
    store.recordLocalLwwAndEnqueue({
      itemKind: 'preference',
      itemKey: key,
      payload: { key, value, updatedAt: ts } satisfies SyncedPreferenceItemPayload,
      calibratedTsMs: ts
    });
  };

  if (patch.themePreference !== undefined) enqueuePref('themePreference', patch.themePreference);
  if (patch.themeTint !== undefined) enqueuePref('themeTint', patch.themeTint);
  if (patch.fontScalePreset !== undefined) enqueuePref('fontScalePreset', patch.fontScalePreset);
  if (typeof patch.compactMode === 'boolean') enqueuePref('compactMode', patch.compactMode);
  if (patch.localePreference !== undefined) enqueuePref('localePreference', patch.localePreference);
  if (typeof resolvedHapticsEnabled === 'boolean') enqueuePref('hapticsEnabled', resolvedHapticsEnabled);
  if (resolvedHapticsIntensity !== undefined) enqueuePref('hapticsIntensity', resolvedHapticsIntensity);
  if (patch.voiceEngine !== undefined) enqueuePref('voiceEngine', patch.voiceEngine);
  if (patch.voiceLanguage !== undefined) enqueuePref('voiceLanguage', patch.voiceLanguage);
  if (patch.voiceTriggerMode !== undefined) enqueuePref('voiceTriggerMode', patch.voiceTriggerMode);
  if (nextPush) enqueuePref('pushNotifications', nextPush);

  let nextSyncedGeneral = store.snapshot.syncedGeneralPreferences;
  const hasGeneralPatch =
    typeof patch.shareCrossEngineMemory === 'boolean' ||
    typeof patch.allowPeerAgentCollaboration === 'boolean';
  if (hasGeneralPatch) {
    nextSyncedGeneral = {
      ...nextSyncedGeneral,
      ...(typeof patch.shareCrossEngineMemory === 'boolean'
        ? { shareCrossEngineMemory: patch.shareCrossEngineMemory }
        : {}),
      ...(typeof patch.allowPeerAgentCollaboration === 'boolean'
        ? { allowPeerAgentCollaboration: patch.allowPeerAgentCollaboration }
        : {})
    };
    store.recordLocalLwwAndEnqueue({
      itemKind: 'preference',
      itemKey: 'general',
      payload: { generalPreferences: nextSyncedGeneral },
      calibratedTsMs: ts
    });
  }

  if (typeof patch.anonymousDiagnosticsEnabled === 'boolean') {
    syncMobileDiagnosticsEnabled(patch.anonymousDiagnosticsEnabled);
  }

  store.updateSnapshot({
    ...(patch.themePreference ? { themePreference: patch.themePreference } : {}),
    ...(patch.themeTint ? { themeTint: patch.themeTint } : {}),
    ...(patch.fontScalePreset ? { fontScalePreset: patch.fontScalePreset } : {}),
    ...(typeof patch.compactMode === 'boolean' ? { compactMode: patch.compactMode } : {}),
    ...(patch.localePreference ? { localePreference: patch.localePreference } : {}),
    ...(typeof resolvedHapticsEnabled === 'boolean'
      ? { hapticsEnabled: resolvedHapticsEnabled }
      : {}),
    ...(resolvedHapticsIntensity ? { hapticsIntensity: resolvedHapticsIntensity } : {}),
    ...(patch.voiceEngine ? { voiceEngine: patch.voiceEngine } : {}),
    ...(patch.voiceLanguage ? { voiceLanguage: patch.voiceLanguage } : {}),
    ...(patch.voiceTriggerMode ? { voiceTriggerMode: patch.voiceTriggerMode } : {}),
    ...(nextPush ? { pushNotifications: nextPush } : {}),
    ...(typeof patch.anonymousDiagnosticsEnabled === 'boolean'
      ? { anonymousDiagnosticsEnabled: patch.anonymousDiagnosticsEnabled }
      : {}),
    ...(typeof patch.shareCrossEngineMemory === 'boolean'
      ? { shareCrossEngineMemory: patch.shareCrossEngineMemory }
      : {}),
    ...(typeof patch.allowPeerAgentCollaboration === 'boolean'
      ? { allowPeerAgentCollaboration: patch.allowPeerAgentCollaboration }
      : {}),
    ...(hasGeneralPatch ? { syncedGeneralPreferences: nextSyncedGeneral } : {})
  });
}

export function updateStoreServerUrl(store: MobileStoreInternals, serverUrl: string): void {
  const normalized = normalizeCloudServerUrl(serverUrl);
  store.cloudApi.setServerUrl(normalized);
  store.updateSnapshot({ serverUrl: normalized });
}
