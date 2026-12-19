import { bytesToHex, utf8ToBytes } from '../crypto/encoding.js';
import { sha256Bytes } from '../crypto/sha256-pbkdf2.js';
import type {
  DiagnosticErrorRecord,
  SanitizedDiagnosticProps
} from './event-names.js';

export const DIAGNOSTIC_REDACTED = '[REDACTED]';
export const MAX_DIAGNOSTIC_PROP_STRING_LENGTH = 64;
export const MAX_DIAGNOSTIC_PROP_KEYS = 24;
export const MAX_DIAGNOSTIC_ERROR_MESSAGE_LENGTH = 200;
export const MAX_DIAGNOSTIC_STACK_FRAMES = 5;

const NON_SENSITIVE_TOKEN_METRIC_PATTERN =
  /(?:^|[-_]|(?<=[a-z]))tokens$|token[-_]?(?:count|usage|limit|budget|details|estimate)|(?:input|output|prompt|completion|cached|reasoning|total|before|after|max)[-_]?tokens?/i;

/** Aligned with `packages/trace/src/redact.ts` plus strict prompt/content/path exclusions. */
const SENSITIVE_OR_CONTENT_KEY_PATTERNS: readonly RegExp[] = [
  /authorization/i,
  /api[-_]?key/i,
  /access[-_]?key/i,
  /private[-_]?key/i,
  /secret/i,
  /pass(?:word|wd|phrase)/i,
  /(?:^|[-_])(?:set[-_]?)?cookie$/i,
  /credentials?/i,
  /(?:^|[-_]|(?<=[a-z]))token$/i,
  /(?:^|[-_])(?:prompt|content|message|text|body|diff|stdout|stderr|snippet|payload|query|command|email)$/i,
  /(?:^|[-_])(?:path|file[-_]?path|cwd|dir|workspace[-_]?root|home[-_]?dir|url|uri|host|ip)$/i
];

const VALID_PROP_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;

const SECRET_AND_PII_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_KEY]'],
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_KEY]'],
  [/\bsk-ant-[A-Za-z0-9_-]{12,}\b/g, DIAGNOSTIC_REDACTED],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, DIAGNOSTIC_REDACTED],
  [/\bAIzaSy[A-Za-z0-9_-]{20,}\b/g, DIAGNOSTIC_REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, DIAGNOSTIC_REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, DIAGNOSTIC_REDACTED],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, DIAGNOSTIC_REDACTED],
  [/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]'],
  [/\b(https?:\/\/)[^/\s@]+:[^/\s@]+@/gi, '$1[REDACTED]@'],
  [/\b(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, '$1?[REDACTED]'],
  [/\/Users\/[^\s/:)"'`]+(?:\/[^\s:)"'`]*)*/g, '/Users/[REDACTED]'],
  [/\/home\/[^\s/:)"'`]+(?:\/[^\s:)"'`]*)*/g, '/home/[REDACTED]'],
  [/[A-Za-z]:\\Users\\[^\s\\:)"'`]+(?:\\[^\s:)"'`]*)*/gi, 'C:\\Users\\[REDACTED]'],
  [/[A-Za-z]:\/Users\/[^\s/:)"'`]+(?:\/[^\s:)"'`]*)*/gi, 'C:/Users/[REDACTED]'],
  [/\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g, '[PRIVATE_IP]'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[EMAIL]']
];

export function isDisallowedDiagnosticKey(key: string): boolean {
  if (!VALID_PROP_KEY_PATTERN.test(key)) {
    return true;
  }
  if (NON_SENSITIVE_TOKEN_METRIC_PATTERN.test(key)) {
    return false;
  }
  return SENSITIVE_OR_CONTENT_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

export function redactDiagnosticText(
  raw: string,
  maxLength: number = MAX_DIAGNOSTIC_PROP_STRING_LENGTH
): string {
  let clean = raw.replace(/[\r\n\t]+/g, ' ').trim();
  for (const [pattern, replacement] of SECRET_AND_PII_PATTERNS) {
    clean = clean.replace(pattern, replacement);
  }
  if (clean.length > maxLength) {
    return clean.slice(0, maxLength);
  }
  return clean;
}

export function sanitizeDiagnosticProps(
  raw?: Record<string, unknown>
): SanitizedDiagnosticProps {
  const out: SanitizedDiagnosticProps = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return out;
  }
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= MAX_DIAGNOSTIC_PROP_KEYS) {
      break;
    }
    if (value === undefined || value === null || isDisallowedDiagnosticKey(key)) {
      continue;
    }
    if (typeof value === 'boolean') {
      out[key] = value;
      count += 1;
      continue;
    }
    if (typeof value === 'number') {
      if (Number.isFinite(value)) {
        out[key] = Math.round(value * 1000) / 1000;
        count += 1;
      }
      continue;
    }
    if (typeof value === 'string') {
      const redacted = redactDiagnosticText(value, MAX_DIAGNOSTIC_PROP_STRING_LENGTH);
      if (redacted.length > 0) {
        out[key] = redacted;
        count += 1;
      }
    }
  }
  return out;
}

function sanitizeStackFrameLine(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('at ')) {
    return null;
  }
  let redacted = redactDiagnosticText(trimmed, 160);
  // Strip any remaining absolute file paths down to basename:line
  redacted = redacted.replace(
    /(?:file:\/\/)?(?:[A-Za-z]:)?(?:\/|\\)(?:[^\s():"'`]+(?:\/|\\))+([^/\s():"'`]+(?::\d+(?::\d+)?)?)/g,
    '[PATH]/$1'
  );
  return redacted.slice(0, 140);
}

export function sanitizeStackFrames(stack?: string): string[] | undefined {
  if (!stack || typeof stack !== 'string') {
    return undefined;
  }
  const frames: string[] = [];
  for (const line of stack.split('\n')) {
    if (frames.length >= MAX_DIAGNOSTIC_STACK_FRAMES) {
      break;
    }
    const clean = sanitizeStackFrameLine(line);
    if (clean) {
      frames.push(clean);
    }
  }
  return frames.length > 0 ? frames : undefined;
}

/**
 * Computes a deterministic 16-hex-char error fingerprint using pure-TS SHA-256
 * after normalizing volatile numbers, UUIDs, hex tokens, and redacted values.
 */
export function computeErrorFingerprint(params: {
  name?: string;
  code?: string;
  stage?: string;
  message?: string;
}): string {
  const normName = redactDiagnosticText(params.name ?? 'Error', 48);
  const normCode = redactDiagnosticText(params.code ?? '', 32);
  const normStage = redactDiagnosticText(params.stage ?? '', 48);
  const normMessage = redactDiagnosticText(params.message ?? '', 160)
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<id>')
    .replace(/\d+/g, '<n>');

  const canonical = `${normName}|${normCode}|${normStage}|${normMessage}`;
  return bytesToHex(sha256Bytes(utf8ToBytes(canonical))).slice(0, 16);
}

export function sanitizeDiagnosticError(
  error: unknown,
  context?: {
    stage?: string;
    code?: string;
    props?: Record<string, unknown>;
    ts?: number;
  }
): DiagnosticErrorRecord {
  const ts = typeof context?.ts === 'number' && Number.isFinite(context.ts) ? context.ts : Date.now();
  let rawName = 'Error';
  let rawCode = context?.code;
  let rawMessage = 'Unknown error';
  let rawStack: string | undefined;

  if (error instanceof Error) {
    rawName = error.name || 'Error';
    rawMessage = error.message || error.name || 'Error';
    rawStack = error.stack;
    const maybeCode = (error as { code?: unknown }).code;
    if (!rawCode && (typeof maybeCode === 'string' || typeof maybeCode === 'number')) {
      rawCode = String(maybeCode);
    }
  } else if (typeof error === 'string') {
    rawMessage = error;
  } else if (error && typeof error === 'object') {
    const rec = error as Record<string, unknown>;
    if (typeof rec.name === 'string') rawName = rec.name;
    if (!rawCode && (typeof rec.code === 'string' || typeof rec.code === 'number')) {
      rawCode = String(rec.code);
    }
    if (typeof rec.message === 'string') rawMessage = rec.message;
  }

  const name = redactDiagnosticText(rawName, 48) || 'Error';
  const code = rawCode ? redactDiagnosticText(rawCode, 32) : undefined;
  const stage = context?.stage ? redactDiagnosticText(context.stage, 48) : undefined;
  const message =
    redactDiagnosticText(rawMessage, MAX_DIAGNOSTIC_ERROR_MESSAGE_LENGTH) || 'Redacted error';
  const stackFrames = sanitizeStackFrames(rawStack);
  const props = sanitizeDiagnosticProps(context?.props);
  const fingerprint = computeErrorFingerprint({ name, code, stage, message });

  return {
    ts,
    name,
    ...(code ? { code } : {}),
    ...(stage ? { stage } : {}),
    message,
    fingerprint,
    ...(stackFrames ? { stackFrames } : {}),
    ...(Object.keys(props).length > 0 ? { props } : {})
  };
}

export function sanitizeCategoryToken(raw: string): string {
  return redactDiagnosticText(raw.toLowerCase(), 32).replace(/[^a-z0-9._:-]/g, '');
}
