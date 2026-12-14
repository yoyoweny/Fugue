export const REDACTED_VALUE = '[REDACTED]';

const NON_SENSITIVE_TOKEN_METRIC_PATTERN =
  /(?:^|[-_]|(?<=[a-z]))tokens$|token[-_]?(?:count|usage|limit|budget|details|estimate)|(?:input|output|prompt|completion|cached|reasoning|total|before|after|max)[-_]?tokens?/i;

const SENSITIVE_KEY_PATTERNS: readonly RegExp[] = [
  /authorization/i,
  /api[-_]?key/i,
  /access[-_]?key/i,
  /private[-_]?key/i,
  /secret/i,
  /pass(?:word|wd)/i,
  /(?:^|[-_])(?:set[-_]?)?cookie$/i,
  /credentials?/i,
  /(?:^|[-_]|(?<=[a-z]))token$/i
];

/**
 * Checks whether an object key represents a sensitive credential field
 * while preserving numeric/telemetry token metrics (e.g., `inputTokens`,
 * `cacheReadTokens`, `prompt_tokens`, `maxTokens`).
 */
export function isSensitiveKey(key: string): boolean {
  if (NON_SENSITIVE_TOKEN_METRIC_PATTERN.test(key)) {
    return false;
  }
  return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

function redactRecursive(value: unknown, ancestors: WeakSet<object>): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }

  if (value instanceof Date) {
    return new Date(value.getTime());
  }

  if (ancestors.has(value)) {
    return '[Circular]';
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactRecursive(item, ancestors));
    }

    const record = value as Record<string, unknown>;
    const sanitized: Record<string, unknown> = {};

    for (const [key, entry] of Object.entries(record)) {
      if (entry === undefined) {
        continue;
      }
      if (entry === null) {
        sanitized[key] = null;
        continue;
      }
      if (isSensitiveKey(key)) {
        sanitized[key] = REDACTED_VALUE;
        continue;
      }
      sanitized[key] = redactRecursive(entry, ancestors);
    }

    return sanitized;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Recursively clones and redacts sensitive fields (`authorization`, `api-key`,
 * `x-api-key`, `token`, `secret`, `password`, etc.) without mutating the input.
 */
export function redactSensitiveData<T>(input: T): T {
  return redactRecursive(input, new WeakSet<object>()) as T;
}
