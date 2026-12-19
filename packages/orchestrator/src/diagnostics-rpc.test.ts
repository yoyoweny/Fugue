import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  clearLocalDiagnosticHistory,
  emitRuntimeError,
  isRuntimeObserverEnabled,
  registerRuntimeObserver,
  setRuntimeObserverEnabled
} from '@fugue/client-core';
import type {
  DiagnosticsExportBundleRpcResult,
  PreferencesGetRpcResult,
  PreferencesUpdateRpcResult
} from '@fugue/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalDaemonGateway } from './gateway.js';
import { LocalWorkspaceOrchestrator } from './orchestrator.js';
import { LocalProviderVault } from './provider-vault.js';
import { RuntimeSettingsStore } from './runtime-config.js';
import { OrchestratorStore } from './store.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fugue-diag-rpc-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  registerRuntimeObserver(null);
  setRuntimeObserverEnabled(true);
  clearLocalDiagnosticHistory();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Daemon diagnostics.exportBundle RPC & anonymousDiagnosticsEnabled persistence', () => {
  it('persists anonymousDiagnosticsEnabled across RuntimeSettingsStore restarts and syncs runtime observer state', async () => {
    const dir = createTempDir();
    const store1 = new RuntimeSettingsStore({ dataDir: dir });
    expect(store1.getGeneralPreferences().anonymousDiagnosticsEnabled ?? true).toBe(true);
    expect(isRuntimeObserverEnabled()).toBe(true);

    const updated = await store1.updateGeneralPreferences({
      anonymousDiagnosticsEnabled: false
    });
    expect(updated.anonymousDiagnosticsEnabled).toBe(false);
    expect(isRuntimeObserverEnabled()).toBe(false);

    // Simulate daemon restart: fresh RuntimeSettingsStore instance reloads from disk
    setRuntimeObserverEnabled(true);
    const store2 = new RuntimeSettingsStore({ dataDir: dir });
    expect(store2.getGeneralPreferences().anonymousDiagnosticsEnabled).toBe(false);
    expect(isRuntimeObserverEnabled()).toBe(false);
  });

  it('serves preferences.update and strictly redacted diagnostics.exportBundle over LocalDaemonGateway', async () => {
    const dir = createTempDir();
    const dbStore = new OrchestratorStore(path.join(dir, 'orchestrator.sqlite'));
    const orchestrator = new LocalWorkspaceOrchestrator({ store: dbStore });
    const runtimeSettings = new RuntimeSettingsStore({ dataDir: dir });
    const providerVault = new LocalProviderVault({ dataDir: dir });
    const fakeKey = ['sk', 'diagtest1234567890abcdefghij'].join('-');
    const fakePath = ['', 'Users', 'devuser', 'private-repo', 'secret.ts'].join('/');

    await providerVault.setCredential({
      provider: 'openai-compat',
      providerId: 'openai',
      apiKey: fakeKey
    });

    emitRuntimeError(new Error(`Boom at ${fakePath} with ${fakeKey}`), { stage: 'rpc_test' });

    const gateway = new LocalDaemonGateway(orchestrator, {
      appVersion: '0.8.0',
      runtimeSettings,
      providerVault
    });

    try {
      const initialPrefs = (await gateway.invokeRpcMethod(
        'preferences.get'
      )) as PreferencesGetRpcResult;
      expect(initialPrefs.preferences.anonymousDiagnosticsEnabled ?? true).toBe(true);

      const updatedPrefs = (await gateway.invokeRpcMethod('preferences.update', {
        anonymousDiagnosticsEnabled: false
      })) as PreferencesUpdateRpcResult;
      expect(updatedPrefs.preferences.anonymousDiagnosticsEnabled).toBe(false);
      expect(isRuntimeObserverEnabled()).toBe(false);

      const exported = (await gateway.invokeRpcMethod('diagnostics.exportBundle', {
        runtime: 'desktop',
        note: `Trouble near ${fakePath} using ${fakeKey}`
      })) as DiagnosticsExportBundleRpcResult;

      expect(exported.externalObserverAttached).toBe(false);
      expect(exported.anonymousDiagnosticsEnabled).toBe(false);
      expect(exported.bundle.schemaVersion).toBe(1);
      expect(exported.bundle.appVersion).toBe('0.8.0');
      expect(exported.bundle.activeProviderCategories).toContain('openai-compat');
      expect(exported.bundle.recentErrors.length).toBeGreaterThanOrEqual(1);
      expect(exported.json).not.toContain(fakeKey);
      expect(exported.json).not.toContain('devuser');
      expect(exported.summary).toContain('Fugue Redacted Diagnostics Report');
    } finally {
      dbStore.close();
    }
  });
});
