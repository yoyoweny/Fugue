import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DIAGNOSTIC_EVENTS,
  DIAGNOSTIC_METRICS,
  clearLocalDiagnosticHistory,
  registerRuntimeObserver,
  type DiagnosticErrorRecord,
  type RedactedDiagnosticBundle,
  type RuntimeObserver,
  type SanitizedDiagnosticProps
} from '@fugue/client-core';
import {
  InMemoryMobileStorage,
  MobileStore,
  buildMobileRedactedBundle,
  emitMobileBootEvent,
  hasExternalRuntimeObserver,
  initMobileDiagnostics,
  resetMobileDiagnosticsForTests,
  submitRedactedDiagnosticBundle,
  trackApprovalDecision,
  trackDiffHunkAction,
  trackReconnectCatchupMs,
  trackSyncPaired,
  trackSyncUnlocked,
  trackVoiceDictationUsed
} from './index';

function createMockObserver() {
  let enabled = true;
  const events: Array<{ name: string; props?: SanitizedDiagnosticProps }> = [];
  const metrics: Array<{ name: string; value: number; props?: SanitizedDiagnosticProps }> = [];
  const errors: DiagnosticErrorRecord[] = [];
  const submittedBundles: RedactedDiagnosticBundle[] = [];

  const observer: RuntimeObserver = {
    trackEvent(name, props) {
      if (!enabled) return;
      events.push({ name, ...(props ? { props } : {}) });
    },
    trackMetric(name, value, props) {
      if (!enabled) return;
      metrics.push({ name, value, ...(props ? { props } : {}) });
    },
    trackError(record) {
      if (!enabled) return;
      errors.push(record);
    },
    async submitDiagnosticBundle(bundle) {
      submittedBundles.push(bundle);
      return { submitted: true, bundleId: 'DIAG-TEST1' };
    },
    async flush() {},
    setEnabled(next) {
      enabled = Boolean(next);
    },
    isEnabled() {
      return enabled;
    }
  };

  return {
    observer,
    events,
    metrics,
    errors,
    submittedBundles,
    isEnabled: () => enabled
  };
}

describe('Mobile open-core diagnostics & overlay isolation', () => {
  afterEach(() => {
    registerRuntimeObserver(null);
    clearLocalDiagnosticHistory();
    resetMobileDiagnosticsForTests();
  });

  it('keeps external observer absent and blocks bundle upload in community mode', async () => {
    initMobileDiagnostics({ platform: 'android', enabled: true });
    expect(hasExternalRuntimeObserver()).toBe(false);

    const store = new MobileStore({ platform: 'android' });
    const built = buildMobileRedactedBundle(store.getSnapshot());
    expect(built.bundle.runtime).toBe('mobile');
    expect(built.bundle.platform).toBe('android');

    const res = await submitRedactedDiagnosticBundle(built.bundle);
    expect(res.submitted).toBe(false);
    expect(res.reason).toBe('no_external_observer');
  });

  it('dispatches lifecycle events, metrics, and redacted bundle receipt when overlay observer is present', async () => {
    const mock = createMockObserver();
    registerRuntimeObserver(mock.observer);
    expect(hasExternalRuntimeObserver()).toBe(true);

    const store = new MobileStore({ platform: 'ios' });
    emitMobileBootEvent(store.getSnapshot());
    emitMobileBootEvent(store.getSnapshot());
    trackVoiceDictationUsed('cloud', 'hold');
    trackSyncPaired('cloud_qr');
    trackSyncUnlocked('delta', 42.6);
    trackReconnectCatchupMs(138.2, true);
    trackApprovalDecision(true, false);
    trackDiffHunkAction('kept');

    expect(mock.events.filter((e) => e.name === DIAGNOSTIC_EVENTS.APP_BOOT)).toHaveLength(1);
    expect(mock.events.map((e) => e.name)).toEqual([
      DIAGNOSTIC_EVENTS.APP_BOOT,
      DIAGNOSTIC_EVENTS.VOICE_DICTATION_USED,
      DIAGNOSTIC_EVENTS.SYNC_PAIRED,
      DIAGNOSTIC_EVENTS.SYNC_UNLOCKED,
      DIAGNOSTIC_EVENTS.APPROVAL_DECISION,
      DIAGNOSTIC_EVENTS.DIFF_HUNK_ACTION
    ]);
    expect(mock.metrics).toEqual([
      {
        name: DIAGNOSTIC_METRICS.PERF_E2EE_UNLOCK_MS,
        value: 43,
        props: { pipeline: 'delta' }
      },
      {
        name: DIAGNOSTIC_METRICS.PERF_RECONNECT_CATCHUP_MS,
        value: 138,
        props: { ok: true }
      }
    ]);

    const built = buildMobileRedactedBundle(store.getSnapshot());
    const uploadRes = await submitRedactedDiagnosticBundle(built.bundle);
    expect(uploadRes).toEqual({ submitted: true, bundleId: 'DIAG-TEST1' });
    expect(mock.submittedBundles).toHaveLength(1);
  });

  it('persists toggle OFF across restarts and stops dispatching telemetry immediately', async () => {
    const mock = createMockObserver();
    const setEnabledSpy = vi.spyOn(mock.observer, 'setEnabled');
    registerRuntimeObserver(mock.observer);

    const storage = new InMemoryMobileStorage();
    const store1 = new MobileStore({ platform: 'android', storage });
    expect(store1.getSnapshot().anonymousDiagnosticsEnabled).toBe(true);

    store1.setPreferences({ anonymousDiagnosticsEnabled: false });
    expect(store1.getSnapshot().anonymousDiagnosticsEnabled).toBe(false);
    expect(setEnabledSpy).toHaveBeenCalledWith(false);
    expect(mock.isEnabled()).toBe(false);

    trackVoiceDictationUsed('live', 'tap');
    expect(mock.events).toHaveLength(0);

    await store1.persistToStorage();

    resetMobileDiagnosticsForTests();
    const store2 = new MobileStore({ platform: 'android', storage });
    await store2.hydrateFromStorage();
    expect(store2.getSnapshot().anonymousDiagnosticsEnabled).toBe(false);
    expect(mock.isEnabled()).toBe(false);

    emitMobileBootEvent(store2.getSnapshot());
    expect(mock.events).toHaveLength(0);
  });

  it('redacts tokens, emails, and user home paths inside redacted diagnostic bundles', () => {
    const fakeKey = ['sk', 'ant', 'secret1234567890abcdef'].join('-');
    const fakeHomePath = ['', 'Users', 'alice', 'private-repo', 'secret.ts'].join('/');
    const fakeEmail = ['alice', 'example.com'].join('@');
    const store = new MobileStore({ platform: 'android' });
    store.appendDiagnosticLog({
      category: 'auth',
      level: 'error',
      summary: `Token failed for ${fakeEmail} with ${fakeKey}`,
      detail: `${fakeHomePath} Bearer top_secret_jwt_token_value`
    });

    const built = buildMobileRedactedBundle(store.getSnapshot());
    expect(built.json).not.toContain(fakeEmail);
    expect(built.json).not.toContain(fakeKey);
    expect(built.json).not.toContain('alice');
    expect(built.json).not.toContain('top_secret_jwt_token_value');
  });
});
