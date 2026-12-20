import { initBuildOverlay } from '@fugue/build-overlay';
import {
  DIAGNOSTIC_EVENTS,
  DIAGNOSTIC_METRICS,
  buildRedactedDiagnosticBundle,
  emitRuntimeError,
  emitRuntimeEvent,
  emitRuntimeMetric,
  hasExternalRuntimeObserver,
  setRuntimeObserverEnabled,
  submitRedactedDiagnosticBundle,
  type BuiltRedactedDiagnosticBundle
} from '@fugue/client-core';
import { MOBILE_APP_VERSION } from './mobile-types';
import type { MobileStoreSnapshot } from '../store/types';

export { hasExternalRuntimeObserver, submitRedactedDiagnosticBundle };

interface ErrorUtilsLike {
  getGlobalHandler?: () => ((error: unknown, isFatal?: boolean) => void) | undefined;
  setGlobalHandler?: (handler: (error: unknown, isFatal?: boolean) => void) => void;
}

let diagnosticsInitialized = false;
let errorHandlersInstalled = false;
let bootEventEmitted = false;

function installGlobalMobileErrorHandlers(): void {
  if (errorHandlersInstalled) {
    return;
  }
  errorHandlersInstalled = true;

  const g = globalThis as {
    ErrorUtils?: ErrorUtilsLike;
    addEventListener?: (type: string, listener: (event: unknown) => void) => void;
  };

  const errorUtils = g.ErrorUtils;
  if (errorUtils && typeof errorUtils.setGlobalHandler === 'function') {
    const prevHandler =
      typeof errorUtils.getGlobalHandler === 'function'
        ? errorUtils.getGlobalHandler()
        : undefined;
    errorUtils.setGlobalHandler((error: unknown, isFatal?: boolean) => {
      emitRuntimeError(error, {
        stage: isFatal ? 'mobile.fatal' : 'mobile.uncaught'
      });
      if (typeof prevHandler === 'function') {
        prevHandler(error, isFatal);
      }
    });
  }

  if (typeof g.addEventListener === 'function') {
    g.addEventListener('unhandledrejection', (event: unknown) => {
      const reason =
        event && typeof event === 'object' && 'reason' in event
          ? (event as { reason?: unknown }).reason
          : event;
      emitRuntimeError(reason, { stage: 'mobile.unhandledrejection' });
    });
  }
}

export function initMobileDiagnostics(opts: {
  platform: 'ios' | 'android' | 'harmonyos';
  enabled: boolean;
}): void {
  setRuntimeObserverEnabled(opts.enabled);
  if (!diagnosticsInitialized) {
    diagnosticsInitialized = true;
    initBuildOverlay({
      appVersion: MOBILE_APP_VERSION,
      platform: opts.platform,
      enabled: opts.enabled
    });
  }
  setRuntimeObserverEnabled(opts.enabled);
  installGlobalMobileErrorHandlers();
}

export function syncMobileDiagnosticsEnabled(enabled: boolean): void {
  setRuntimeObserverEnabled(enabled);
}

export function emitMobileBootEvent(snapshot: MobileStoreSnapshot): void {
  if (bootEventEmitted) {
    return;
  }
  bootEventEmitted = true;
  emitRuntimeEvent(DIAGNOSTIC_EVENTS.APP_BOOT, {
    platform: snapshot.platform,
    theme: snapshot.themePreference,
    locale: snapshot.localePreference,
    hasCloudAuth: Boolean(snapshot.authSession)
  });
}

export function buildMobileRedactedBundle(
  snapshot: MobileStoreSnapshot,
  nowMs?: number
): BuiltRedactedDiagnosticBundle {
  const activeProviderCategories = Object.entries(snapshot.directCredentials)
    .filter(([, cred]) => Boolean(cred?.apiKey?.trim()))
    .map(([slotId]) => slotId);

  const extraErrors = snapshot.diagnosticLogs
    .filter((entry) => entry.level === 'error' || entry.level === 'warn')
    .slice(-15)
    .map((entry) => ({
      ts: entry.timestamp,
      name: `Log.${entry.category}`,
      stage: entry.category,
      message: entry.detail ? `${entry.summary}: ${entry.detail}` : entry.summary,
      fingerprint: ''
    }));

  return buildRedactedDiagnosticBundle({
    appVersion: MOBILE_APP_VERSION,
    runtime: 'mobile',
    platform: snapshot.platform,
    arch: 'hermes',
    activeProviderCategories,
    featureFlags: {
      relayState: snapshot.relayState,
      e2eeUnlocked: snapshot.e2eeUnlocked,
      hasCloudAuth: Boolean(snapshot.authSession),
      onlineHostCount: snapshot.hostDevices.filter((d) => d.online).length,
      lanHostCount: snapshot.lanHosts.length,
      pendingOutboxCount: snapshot.pendingOutboxCount,
      syncCursorSeq: snapshot.syncCursorSeq,
      themePreference: snapshot.themePreference,
      themeTint: snapshot.themeTint,
      localePreference: snapshot.localePreference,
      voiceEngine: snapshot.voiceEngine,
      anonymousDiagnosticsEnabled: snapshot.anonymousDiagnosticsEnabled,
      hasExternalObserver: hasExternalRuntimeObserver()
    },
    extraErrors,
    now: typeof nowMs === 'number' ? new Date(nowMs) : undefined
  });
}

export function trackVoiceDictationUsed(
  engine: 'live' | 'cloud',
  triggerMode: string
): void {
  emitRuntimeEvent(DIAGNOSTIC_EVENTS.VOICE_DICTATION_USED, {
    engine,
    triggerMode
  });
}

export function trackSyncPaired(mode: 'cloud_qr' | 'lan_qr'): void {
  emitRuntimeEvent(DIAGNOSTIC_EVENTS.SYNC_PAIRED, { mode });
}

export function trackSyncUnlocked(
  pipeline: 'delta' | 'legacy',
  durationMs: number
): void {
  const safeDuration = Math.max(0, Math.round(durationMs));
  emitRuntimeEvent(DIAGNOSTIC_EVENTS.SYNC_UNLOCKED, { pipeline });
  emitRuntimeMetric(DIAGNOSTIC_METRICS.PERF_E2EE_UNLOCK_MS, safeDuration, {
    pipeline
  });
}

export function trackReconnectCatchupMs(durationMs: number, ok: boolean): void {
  emitRuntimeMetric(
    DIAGNOSTIC_METRICS.PERF_RECONNECT_CATCHUP_MS,
    Math.max(0, Math.round(durationMs)),
    { ok }
  );
}

export function trackApprovalDecision(
  approved: boolean,
  rememberForSession: boolean
): void {
  emitRuntimeEvent(DIAGNOSTIC_EVENTS.APPROVAL_DECISION, {
    decision: approved ? 'approved' : 'denied',
    rememberForSession
  });
}

export function trackDiffHunkAction(
  decision: 'kept' | 'reverted' | 'pending'
): void {
  emitRuntimeEvent(DIAGNOSTIC_EVENTS.DIFF_HUNK_ACTION, {
    action: decision
  });
}

export function resetMobileDiagnosticsForTests(): void {
  diagnosticsInitialized = false;
  bootEventEmitted = false;
}
