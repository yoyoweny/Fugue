import { initBuildOverlay } from '@fugue/build-overlay';
import {
  DIAGNOSTIC_EVENTS,
  DIAGNOSTIC_METRICS,
  emitRuntimeError,
  emitRuntimeEvent,
  emitRuntimeMetric,
  setRuntimeObserverEnabled
} from '@fugue/client-core';
import { readStoredBooleanPreference, STORAGE_KEYS, writeStoredValue } from '../state/helpers/preferences-storage';

let initialized = false;
let firstMessageTracked = false;
let firstTokenTracked = false;
const turnStartAtByAgent = new Map<string, number>();

export function initDesktopDiagnostics(appVersion = '0.10.0'): void {
  if (initialized) {
    return;
  }
  initialized = true;
  const enabled = readStoredBooleanPreference(STORAGE_KEYS.anonymousDiagnosticsEnabled, true);
  initBuildOverlay({ appVersion, enabled });
  setRuntimeObserverEnabled(enabled);

  emitRuntimeEvent(DIAGNOSTIC_EVENTS.APP_BOOT, {
    runtime: 'desktop'
  });

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('error', (event) => {
      emitRuntimeError(event.error ?? event.message, { stage: 'window.error' });
    });
    window.addEventListener('unhandledrejection', (event) => {
      emitRuntimeError(event.reason, { stage: 'window.unhandledrejection' });
    });
  }
}

export function syncDesktopDiagnosticsEnabled(enabled: boolean): void {
  writeStoredValue(STORAGE_KEYS.anonymousDiagnosticsEnabled, enabled ? 'true' : 'false');
  setRuntimeObserverEnabled(enabled);
}

export function trackPromptSubmitted(agentId: string, engineType?: string, mode?: string): void {
  turnStartAtByAgent.set(agentId, Date.now());
  if (!firstMessageTracked) {
    firstMessageTracked = true;
    emitRuntimeEvent(DIAGNOSTIC_EVENTS.CHAT_FIRST_MESSAGE_SENT, {
      ...(engineType ? { engine: engineType } : {}),
      ...(mode ? { mode } : {})
    });
  }
}

export function trackFirstTokenIfPending(agentId: string, engineType?: string): void {
  const startedAt = turnStartAtByAgent.get(agentId);
  if (startedAt === undefined) {
    return;
  }
  const ttftMs = Math.max(0, Date.now() - startedAt);
  turnStartAtByAgent.delete(agentId);
  emitRuntimeMetric(DIAGNOSTIC_METRICS.PERF_TTFT_MS, ttftMs, {
    ...(engineType ? { engine: engineType } : {})
  });
  if (!firstTokenTracked) {
    firstTokenTracked = true;
    emitRuntimeEvent(DIAGNOSTIC_EVENTS.CHAT_FIRST_TOKEN_RECEIVED, {
      ...(engineType ? { engine: engineType } : {})
    });
  }
}

export function trackTurnCompleted(agentId: string, status: string, engineType?: string): void {
  turnStartAtByAgent.delete(agentId);
  emitRuntimeEvent(DIAGNOSTIC_EVENTS.CHAT_TURN_COMPLETED, {
    status,
    ...(engineType ? { engine: engineType } : {})
  });
}

export function trackEngineSelected(engineType: string): void {
  emitRuntimeEvent(DIAGNOSTIC_EVENTS.ENGINE_SELECTED, { engine: engineType });
}

export function trackModeSwitched(mode: string): void {
  emitRuntimeEvent(DIAGNOSTIC_EVENTS.MODE_SWITCHED, { mode });
}

export function trackWorkbenchTabOpened(tab: string): void {
  emitRuntimeEvent(DIAGNOSTIC_EVENTS.WORKBENCH_TAB_OPENED, { tab });
}

export function trackDiffHunkAction(action: 'keep' | 'revert' | 'undo'): void {
  emitRuntimeEvent(DIAGNOSTIC_EVENTS.DIFF_HUNK_ACTION, { action });
}
