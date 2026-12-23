import type {
  DiagnosticErrorRecord,
  RedactedDiagnosticBundle,
  SanitizedDiagnosticEventEntry
} from './event-names.js';
import { getRecentDiagnosticErrors, getRecentDiagnosticEvents } from './observer.js';
import {
  redactDiagnosticText,
  sanitizeCategoryToken,
  sanitizeDiagnosticError,
  sanitizeDiagnosticProps
} from './privacy-sanitizer.js';

export interface BuildDiagnosticBundleInput {
  appVersion?: string;
  runtime?: RedactedDiagnosticBundle['runtime'];
  platform?: string;
  arch?: string;
  activeProviderCategories?: readonly string[];
  activeAcpCategories?: readonly string[];
  featureFlags?: Record<string, unknown>;
  extraEvents?: readonly SanitizedDiagnosticEventEntry[];
  extraErrors?: readonly DiagnosticErrorRecord[];
  includeLocalHistory?: boolean;
  note?: string;
  now?: Date;
}

export interface BuiltRedactedDiagnosticBundle {
  bundle: RedactedDiagnosticBundle;
  json: string;
  summary: string;
}

const MAX_BUNDLE_EVENTS = 100;
const MAX_BUNDLE_ERRORS = 50;

function sanitizeCategoryList(raw?: readonly string[]): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      continue;
    }
    const clean = sanitizeCategoryToken(item);
    if (clean.length > 0 && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out.sort();
}

function sanitizeEventEntry(
  entry: SanitizedDiagnosticEventEntry
): SanitizedDiagnosticEventEntry | null {
  if (!entry || typeof entry !== 'object') {
    return null;
  }
  const kind = entry.kind === 'metric' ? 'metric' : 'event';
  const name = redactDiagnosticText(String(entry.name ?? ''), 64).replace(/[^A-Za-z0-9._-]/g, '');
  if (!name) {
    return null;
  }
  const ts = typeof entry.ts === 'number' && Number.isFinite(entry.ts) ? entry.ts : Date.now();
  const props = sanitizeDiagnosticProps(entry.props as Record<string, unknown> | undefined);
  const hasProps = Object.keys(props).length > 0;
  return {
    kind,
    name,
    ts,
    ...(kind === 'metric' && typeof entry.value === 'number' && Number.isFinite(entry.value)
      ? { value: Math.round(entry.value * 1000) / 1000 }
      : {}),
    ...(hasProps ? { props } : {})
  };
}

function sanitizeErrorEntry(entry: DiagnosticErrorRecord): DiagnosticErrorRecord {
  return sanitizeDiagnosticError(
    {
      name: entry.name,
      code: entry.code,
      message: entry.message
    },
    {
      stage: entry.stage,
      code: entry.code,
      props: entry.props,
      ts: entry.ts
    }
  );
}

/**
 * Builds a strictly redacted diagnostic bundle (JSON + human-readable summary)
 * suitable for local export or optional user-triggered submission.
 * Guaranteed to contain zero prompts, zero user paths, zero API keys, and zero tokens.
 */
export function buildRedactedDiagnosticBundle(
  input: BuildDiagnosticBundleInput = {}
): BuiltRedactedDiagnosticBundle {
  const generatedAt = (input.now ?? new Date()).toISOString();
  const includeLocalHistory = input.includeLocalHistory ?? true;

  const mergedEventsRaw: SanitizedDiagnosticEventEntry[] = [
    ...(includeLocalHistory ? getRecentDiagnosticEvents() : []),
    ...(input.extraEvents ?? [])
  ];
  const recentEvents = mergedEventsRaw
    .map(sanitizeEventEntry)
    .filter((entry): entry is SanitizedDiagnosticEventEntry => entry !== null)
    .sort((a, b) => a.ts - b.ts)
    .slice(-MAX_BUNDLE_EVENTS);

  const mergedErrorsRaw: DiagnosticErrorRecord[] = [
    ...(includeLocalHistory ? getRecentDiagnosticErrors() : []),
    ...(input.extraErrors ?? [])
  ];
  const recentErrors = mergedErrorsRaw
    .map(sanitizeErrorEntry)
    .sort((a, b) => a.ts - b.ts)
    .slice(-MAX_BUNDLE_ERRORS);

  const featureFlags = sanitizeDiagnosticProps(input.featureFlags);
  const note = input.note ? redactDiagnosticText(input.note, 200) : undefined;

  const bundle: RedactedDiagnosticBundle = {
    schemaVersion: 1,
    generatedAt,
    appVersion: redactDiagnosticText(input.appVersion ?? '0.10.0', 32) || '0.10.0',
    runtime: input.runtime ?? 'unknown',
    platform: redactDiagnosticText(input.platform ?? 'unknown', 32) || 'unknown',
    arch: redactDiagnosticText(input.arch ?? 'unknown', 32) || 'unknown',
    activeProviderCategories: sanitizeCategoryList(input.activeProviderCategories),
    activeAcpCategories: sanitizeCategoryList(input.activeAcpCategories),
    ...(Object.keys(featureFlags).length > 0 ? { featureFlags } : {}),
    recentEvents,
    recentErrors,
    ...(note ? { note } : {})
  };

  const json = JSON.stringify(bundle, null, 2);
  const summaryLines = [
    'Fugue Redacted Diagnostics Report (schema v1)',
    `Generated: ${bundle.generatedAt}`,
    `App: ${bundle.appVersion} (${bundle.runtime} · ${bundle.platform}/${bundle.arch})`,
    `Active Providers: ${bundle.activeProviderCategories.join(', ') || 'none'}`,
    `Active ACP Engines: ${bundle.activeAcpCategories.join(', ') || 'none'}`,
    `Recorded Events/Metrics: ${bundle.recentEvents.length}`,
    `Recorded Errors: ${bundle.recentErrors.length}`
  ];
  if (bundle.recentErrors.length > 0) {
    summaryLines.push('Recent Error Fingerprints:');
    for (const err of bundle.recentErrors.slice(-5)) {
      summaryLines.push(
        `  - [${err.fingerprint}] ${err.name}${err.stage ? ` (${err.stage})` : ''}: ${err.message}`
      );
    }
  }
  if (bundle.note) {
    summaryLines.push(`Note: ${bundle.note}`);
  }

  return {
    bundle,
    json,
    summary: summaryLines.join('\n')
  };
}
