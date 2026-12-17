import { ContextOverflowError } from '@fugue/protocol';

export interface FetchRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export type FetchLike = (url: string, init?: FetchRequestInit) => Promise<Response>;

export class ProviderHttpError extends Error {
  readonly statusCode: number;
  readonly providerBody: string;

  constructor(message: string, statusCode: number, providerBody: string) {
    super(message);
    this.name = 'ProviderHttpError';
    this.statusCode = statusCode;
    this.providerBody = providerBody;
  }
}

const SENSITIVE_HEADER_PATTERNS: readonly RegExp[] = [
  /authorization/i,
  /api[-_]?key/i,
  /secret/i,
  /password/i,
  /cookie/i,
  /credential/i,
  /(?:^|[-_])token$/i
];

const SENSITIVE_QUERY_PARAM_REGEX =
  /([?&](?:key|api[_-]?key|token|access[_-]?token|secret|auth)=)[^&#]*/gi;

const CONTEXT_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /context_length_exceeded/i,
  /maximum context length/i,
  /context (?:window|length|limit).*(?:exceed|limit|too long|overflow)/i,
  /exceed.*context limit/i,
  /(?:prompt|input|message|request)\s+(?:is\s+)?too\s+(?:long|large)/i,
  /request_too_large/i,
  /too many tokens/i,
  /tokens?.*(?:exceed|limit|maximum)/i,
  /exceeds?\s+the\s+maximum/i,
  /payload\s+(?:size\s+)?(?:too large|exceeds)/i,
  /range of input length should be/i,
  /上下文长度|超出最大|超过最大长度|输入过长/
];

const HTML_BODY_START_PATTERN = /^[\s\uFEFF]*(?:<!doctype\s+html\b|<html\b|<head\b|<body\b)/i;

/**
 * Determines whether a provider HTTP status + error body represents a context window overflow.
 */
export function isContextOverflowResponse(statusCode: number, bodyText: string): boolean {
  if (statusCode === 413) {
    return true;
  }
  if (statusCode !== 400) {
    return false;
  }
  return CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(bodyText));
}

export function extractErrorSummary(bodyText: string, fallback: string): string {
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: unknown; code?: unknown };
      message?: unknown;
    };
    if (typeof parsed.error?.message === 'string' && parsed.error.message.length > 0) {
      return parsed.error.message;
    }
    if (typeof parsed.message === 'string' && parsed.message.length > 0) {
      return parsed.message;
    }
  } catch {
    // Non-JSON error body; fall back to trimmed raw text.
  }
  const trimmed = bodyText.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 300) : fallback;
}

export function redactSnapshotHeaders(headers: Record<string, string>): Record<string, string> {
  const redacted: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const isSensitive = SENSITIVE_HEADER_PATTERNS.some((pattern) => pattern.test(key));
    if (!isSensitive) {
      redacted[key] = value;
      continue;
    }
    const schemeMatch = /^(Bearer|Basic|Token)\s+.+$/i.exec(value);
    redacted[key] = schemeMatch?.[1] ? `${schemeMatch[1]} [REDACTED]` : '[REDACTED]';
  }
  return redacted;
}

/**
 * Redacts sensitive query string parameters (e.g., Gemini `?key=...`) in request snapshots.
 */
export function redactSnapshotUrl(url: string): string {
  return url.replace(SENSITIVE_QUERY_PARAM_REGEX, '$1[REDACTED]');
}

export function looksLikeHtmlBody(text: string): boolean {
  return HTML_BODY_START_PATTERN.test(text);
}

/**
 * Validates HTTP 200 streaming response headers before starting SSE parsing (`P1-14`).
 * Rejects upstream reverse-proxy HTML error pages (`text/html`) and JSON error envelopes
 * (`application/json`) rather than silently completing an empty stream as `end_turn`.
 */
export async function assertValidSseResponseHeaders(
  response: Response,
  providerLabel: string
): Promise<void> {
  const rawContentType = response.headers?.get('content-type') ?? '';
  const contentType = rawContentType.toLowerCase();
  if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
    const snippet = (await response.text().catch(() => '')).slice(0, 500);
    throw new ProviderHttpError(
      `${providerLabel} upstream gateway error (HTTP ${response.status}): expected SSE stream, received HTML (${rawContentType || 'text/html'}).`,
      response.status,
      snippet
    );
  }
  if (contentType.includes('application/json')) {
    const bodyText = (await response.text().catch(() => '')).slice(0, 1_000);
    const summary = extractErrorSummary(
      bodyText,
      `expected SSE stream, received JSON (${rawContentType})`
    );
    if (isContextOverflowResponse(400, bodyText)) {
      throw new ContextOverflowError(
        `${providerLabel} context overflow (HTTP ${response.status}): ${summary}`,
        response.status,
        bodyText
      );
    }
    throw new ProviderHttpError(
      `${providerLabel} protocol error (HTTP ${response.status}): ${summary}`,
      response.status,
      bodyText
    );
  }
}
