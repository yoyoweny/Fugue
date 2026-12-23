import {
  buildRedactedDiagnosticBundle,
  hasExternalRuntimeObserver,
  type DiagnosticErrorRecord,
  type SanitizedDiagnosticEventEntry
} from '@fugue/client-core';
import {
  DEFAULT_GENERAL_USER_PREFERENCES,
  type DiagnosticsExportBundleRpcResult
} from '@fugue/protocol';
import type { LocalProviderVault } from '../provider-vault.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { GatewayAcpController, RpcMethodHandler } from './types.js';

export interface DiagnosticsRpcRegistrationContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  appVersion?: string;
  providerVault?: LocalProviderVault;
  runtimeSettings?: RuntimeSettingsStore;
  acpController?: GatewayAcpController;
}

function collectActiveProviderCategories(
  providerVault?: LocalProviderVault,
  runtimeSettings?: RuntimeSettingsStore
): string[] {
  const categories = new Set<string>();
  if (providerVault) {
    for (const status of [
      ...providerVault.listStatuses(),
      ...providerVault.listAccountStatuses()
    ]) {
      if (status.configured) {
        categories.add(status.provider);
      }
    }
  }
  if (runtimeSettings) {
    for (const model of runtimeSettings.listConfiguredModels()) {
      if (model.enabled) {
        categories.add(model.provider);
      }
    }
  }
  return [...categories];
}

function collectActiveAcpCategories(runtimeSettings?: RuntimeSettingsStore): string[] {
  const categories = new Set<string>();
  if (runtimeSettings) {
    for (const acp of runtimeSettings.listStoredAcpAgents()) {
      if (acp.enabled) {
        categories.add(acp.presetId);
      }
    }
  }
  return [...categories];
}

export function registerDiagnosticsRpcMethods(ctx: DiagnosticsRpcRegistrationContext): void {
  const { registerMethod, appVersion, providerVault, runtimeSettings } = ctx;

  registerMethod('diagnostics.exportBundle', (params): DiagnosticsExportBundleRpcResult => {
    const runtime =
      params.runtime === 'desktop' ||
      params.runtime === 'daemon' ||
      params.runtime === 'mobile' ||
      params.runtime === 'unknown'
        ? params.runtime
        : 'daemon';
    const note = typeof params.note === 'string' ? params.note : undefined;
    const clientEvents = Array.isArray(params.clientEvents)
      ? (params.clientEvents as SanitizedDiagnosticEventEntry[])
      : undefined;
    const clientErrors = Array.isArray(params.clientErrors)
      ? (params.clientErrors as DiagnosticErrorRecord[])
      : undefined;

    const prefs = runtimeSettings
      ? runtimeSettings.getGeneralPreferences()
      : DEFAULT_GENERAL_USER_PREFERENCES;
    const anonymousDiagnosticsEnabled = prefs.anonymousDiagnosticsEnabled ?? true;

    const built = buildRedactedDiagnosticBundle({
      appVersion: appVersion ?? '0.10.0',
      runtime,
      platform: process.platform,
      arch: process.arch,
      activeProviderCategories: collectActiveProviderCategories(providerVault, runtimeSettings),
      activeAcpCategories: collectActiveAcpCategories(runtimeSettings),
      featureFlags: {
        externalObserverAttached: hasExternalRuntimeObserver(),
        anonymousDiagnosticsEnabled
      },
      ...(clientEvents ? { extraEvents: clientEvents } : {}),
      ...(clientErrors ? { extraErrors: clientErrors } : {}),
      ...(note ? { note } : {})
    });

    return {
      bundle: built.bundle,
      json: built.json,
      summary: built.summary,
      externalObserverAttached: hasExternalRuntimeObserver(),
      anonymousDiagnosticsEnabled
    };
  });
}
