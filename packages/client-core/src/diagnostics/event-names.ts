/**
 * Canonical local observability event and metric names shared across Desktop,
 * Daemon, and Mobile runtimes (`@fugue/client-core`).
 */

export const DIAGNOSTIC_EVENTS = {
  APP_BOOT: 'app.boot',
  ONBOARDING_MODEL_CONFIGURED: 'onboarding.model_configured',
  CHAT_FIRST_MESSAGE_SENT: 'chat.first_message_sent',
  CHAT_FIRST_TOKEN_RECEIVED: 'chat.first_token_received',
  CHAT_TURN_COMPLETED: 'chat.turn_completed',
  ENGINE_SELECTED: 'engine.selected',
  MODE_SWITCHED: 'mode.switched',
  WORKBENCH_TAB_OPENED: 'workbench.tab_opened',
  DIFF_HUNK_ACTION: 'diff.hunk_action',
  APPROVAL_DECISION: 'approval.decision',
  VOICE_DICTATION_USED: 'voice.dictation_used',
  KB_FILE_IMPORTED: 'kb.file_imported',
  SYNC_PAIRED: 'sync.paired',
  SYNC_UNLOCKED: 'sync.unlocked',
  ERROR_CAPTURED: 'error.captured'
} as const;

export type DiagnosticEventName = (typeof DIAGNOSTIC_EVENTS)[keyof typeof DIAGNOSTIC_EVENTS];

export const ALL_DIAGNOSTIC_EVENT_NAMES: readonly DiagnosticEventName[] =
  Object.values(DIAGNOSTIC_EVENTS);

export const DIAGNOSTIC_METRICS = {
  PERF_TTFT_MS: 'perf.ttft_ms',
  PERF_RECONNECT_CATCHUP_MS: 'perf.reconnect_catchup_ms',
  PERF_E2EE_UNLOCK_MS: 'perf.e2ee_unlock_ms'
} as const;

export type DiagnosticMetricName = (typeof DIAGNOSTIC_METRICS)[keyof typeof DIAGNOSTIC_METRICS];

export const ALL_DIAGNOSTIC_METRIC_NAMES: readonly DiagnosticMetricName[] =
  Object.values(DIAGNOSTIC_METRICS);

export type DiagnosticPrimitiveValue = string | number | boolean;
export type SanitizedDiagnosticProps = Record<string, DiagnosticPrimitiveValue>;

export interface SanitizedDiagnosticEventEntry {
  kind: 'event' | 'metric';
  name: string;
  ts: number;
  value?: number;
  props?: SanitizedDiagnosticProps;
}

export interface DiagnosticErrorRecord {
  ts: number;
  name: string;
  code?: string;
  stage?: string;
  message: string;
  fingerprint: string;
  stackFrames?: string[];
  props?: SanitizedDiagnosticProps;
}

export interface RedactedDiagnosticBundle {
  schemaVersion: 1;
  generatedAt: string;
  appVersion: string;
  runtime: 'desktop' | 'daemon' | 'mobile' | 'unknown';
  platform: string;
  arch: string;
  activeProviderCategories: string[];
  activeAcpCategories: string[];
  featureFlags?: SanitizedDiagnosticProps;
  recentEvents: SanitizedDiagnosticEventEntry[];
  recentErrors: DiagnosticErrorRecord[];
  note?: string;
}

export interface DiagnosticBundleSubmitResult {
  submitted: boolean;
  bundleId?: string;
  reason?: string;
}
