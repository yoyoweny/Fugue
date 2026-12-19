import type {
  DiagnosticBundleSubmitResult,
  DiagnosticErrorRecord,
  DiagnosticEventName,
  DiagnosticMetricName,
  RedactedDiagnosticBundle,
  SanitizedDiagnosticEventEntry,
  SanitizedDiagnosticProps
} from './event-names.js';
import {
  redactDiagnosticText,
  sanitizeDiagnosticError,
  sanitizeDiagnosticProps
} from './privacy-sanitizer.js';

export interface RuntimeObserver {
  trackEvent(name: string, props?: SanitizedDiagnosticProps, ts?: number): void;
  trackMetric(name: string, value: number, props?: SanitizedDiagnosticProps, ts?: number): void;
  trackError(record: DiagnosticErrorRecord): void;
  submitDiagnosticBundle?(
    bundle: RedactedDiagnosticBundle
  ): Promise<DiagnosticBundleSubmitResult>;
  flush(): Promise<void>;
  setEnabled(enabled: boolean): void;
  isEnabled(): boolean;
}

const MAX_RECENT_EVENTS = 80;
const MAX_RECENT_ERRORS = 40;

let noopEnabledState = false;

export const NOOP_RUNTIME_OBSERVER: RuntimeObserver = {
  trackEvent(): void {
    // Open-source default: zero network calls, zero side effects.
  },
  trackMetric(): void {
    // Open-source default: zero network calls, zero side effects.
  },
  trackError(): void {
    // Open-source default: zero network calls, zero side effects.
  },
  async flush(): Promise<void> {
    // No-op.
  },
  setEnabled(enabled: boolean): void {
    noopEnabledState = Boolean(enabled);
  },
  isEnabled(): boolean {
    return noopEnabledState;
  }
};

let activeObserver: RuntimeObserver = NOOP_RUNTIME_OBSERVER;
let observerEnabled = true;
const recentEvents: SanitizedDiagnosticEventEntry[] = [];
const recentErrors: DiagnosticErrorRecord[] = [];

function pushBounded<T>(list: T[], item: T, maxLen: number): void {
  list.push(item);
  if (list.length > maxLen) {
    list.splice(0, list.length - maxLen);
  }
}

function sanitizeEventOrMetricName(name: string): string {
  return redactDiagnosticText(name, 64).replace(/[^A-Za-z0-9._-]/g, '');
}

/**
 * Registers an external runtime observer (typically injected by a private build-time
 * overlay). Passing `null` restores `NOOP_RUNTIME_OBSERVER`.
 */
export function registerRuntimeObserver(observer: RuntimeObserver | null): void {
  activeObserver = observer ?? NOOP_RUNTIME_OBSERVER;
  try {
    activeObserver.setEnabled(observerEnabled);
  } catch {
    // Never let observer hooks break runtime initialization.
  }
}

/**
 * Returns `false` in open-source builds where no external build-time overlay is attached.
 */
export function hasExternalRuntimeObserver(): boolean {
  return activeObserver !== NOOP_RUNTIME_OBSERVER;
}

export function setRuntimeObserverEnabled(enabled: boolean): void {
  observerEnabled = Boolean(enabled);
  try {
    activeObserver.setEnabled(observerEnabled);
  } catch {
    // Ignore observer state errors.
  }
}

export function isRuntimeObserverEnabled(): boolean {
  if (!hasExternalRuntimeObserver()) {
    return observerEnabled;
  }
  try {
    return observerEnabled && activeObserver.isEnabled();
  } catch {
    return false;
  }
}

export function emitRuntimeEvent(
  name: DiagnosticEventName | string,
  props?: Record<string, unknown>,
  ts = Date.now()
): void {
  const safeName = sanitizeEventOrMetricName(name);
  if (!safeName) {
    return;
  }
  const safeTs = Number.isFinite(ts) ? ts : Date.now();
  const safeProps = sanitizeDiagnosticProps(props);
  const hasProps = Object.keys(safeProps).length > 0;

  pushBounded(
    recentEvents,
    {
      kind: 'event',
      name: safeName,
      ts: safeTs,
      ...(hasProps ? { props: safeProps } : {})
    },
    MAX_RECENT_EVENTS
  );

  if (!observerEnabled) {
    return;
  }
  try {
    activeObserver.trackEvent(safeName, hasProps ? safeProps : undefined, safeTs);
  } catch {
    // Diagnostics must never disrupt runtime execution.
  }
}

export function emitRuntimeMetric(
  name: DiagnosticMetricName | string,
  value: number,
  props?: Record<string, unknown>,
  ts = Date.now()
): void {
  if (!Number.isFinite(value)) {
    return;
  }
  const safeName = sanitizeEventOrMetricName(name);
  if (!safeName) {
    return;
  }
  const safeValue = Math.round(value * 1000) / 1000;
  const safeTs = Number.isFinite(ts) ? ts : Date.now();
  const safeProps = sanitizeDiagnosticProps(props);
  const hasProps = Object.keys(safeProps).length > 0;

  pushBounded(
    recentEvents,
    {
      kind: 'metric',
      name: safeName,
      value: safeValue,
      ts: safeTs,
      ...(hasProps ? { props: safeProps } : {})
    },
    MAX_RECENT_EVENTS
  );

  if (!observerEnabled) {
    return;
  }
  try {
    activeObserver.trackMetric(safeName, safeValue, hasProps ? safeProps : undefined, safeTs);
  } catch {
    // Diagnostics must never disrupt runtime execution.
  }
}

export function emitRuntimeError(
  error: unknown,
  context?: {
    stage?: string;
    code?: string;
    props?: Record<string, unknown>;
    ts?: number;
  }
): DiagnosticErrorRecord {
  const record = sanitizeDiagnosticError(error, context);
  pushBounded(recentErrors, record, MAX_RECENT_ERRORS);

  if (observerEnabled) {
    try {
      activeObserver.trackError(record);
    } catch {
      // Diagnostics must never disrupt runtime execution.
    }
  }
  return record;
}

export async function submitRedactedDiagnosticBundle(
  bundle: RedactedDiagnosticBundle
): Promise<DiagnosticBundleSubmitResult> {
  if (!hasExternalRuntimeObserver() || !activeObserver.submitDiagnosticBundle) {
    return {
      submitted: false,
      reason: 'no_external_observer'
    };
  }
  try {
    return await activeObserver.submitDiagnosticBundle(bundle);
  } catch (err) {
    return {
      submitted: false,
      reason: redactDiagnosticText(err instanceof Error ? err.message : String(err), 64)
    };
  }
}

export async function flushRuntimeObserver(): Promise<void> {
  try {
    await activeObserver.flush();
  } catch {
    // Never throw on flush.
  }
}

export function getRecentDiagnosticEvents(): SanitizedDiagnosticEventEntry[] {
  return recentEvents.map((entry) => ({
    ...entry,
    ...(entry.props ? { props: { ...entry.props } } : {})
  }));
}

export function getRecentDiagnosticErrors(): DiagnosticErrorRecord[] {
  return recentErrors.map((entry) => ({
    ...entry,
    ...(entry.stackFrames ? { stackFrames: [...entry.stackFrames] } : {}),
    ...(entry.props ? { props: { ...entry.props } } : {})
  }));
}

export function clearLocalDiagnosticHistory(): void {
  recentEvents.length = 0;
  recentErrors.length = 0;
}
