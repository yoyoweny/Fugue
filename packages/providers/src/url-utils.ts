import { redactSnapshotUrl } from './adapter-utils.js';

export const DEFAULT_OPENAI_COMPAT_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * Normalizes an OpenAI-compatible base URL so model discovery (`/models`),
 * vault persistence, and `/chat/completions` inference always target the same
 * canonical prefix:
 * - Strips trailing slashes and accidentally pasted `/chat/completions` or `/models` suffixes
 * - Appends `/v1` when given a bare origin (e.g. `https://api.deepseek.com` or `http://127.0.0.1:11434`)
 * - Preserves custom versioned paths (e.g. `https://open.bigmodel.cn/api/paas/v4`, `https://proxy.test/openai/v1`)
 */
export function normalizeOpenAICompatBaseUrl(rawUrl?: string): string {
  const raw = rawUrl?.trim();
  if (!raw) {
    return DEFAULT_OPENAI_COMPAT_BASE_URL;
  }

  let trimmed = raw.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(trimmed)) {
    trimmed = trimmed.slice(0, -'/chat/completions'.length).replace(/\/+$/, '');
  } else if (/\/models$/i.test(trimmed)) {
    trimmed = trimmed.slice(0, -'/models'.length).replace(/\/+$/, '');
  }

  if (trimmed.length === 0) {
    return DEFAULT_OPENAI_COMPAT_BASE_URL;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname === '' || parsed.pathname === '/') {
      return `${trimmed}/v1`;
    }
  } catch {
    // Non-standard URL string; return cleaned value without throwing.
  }

  return trimmed;
}

/**
 * Normalizes a Google Gemini native REST base URL so `/models` discovery,
 * vault persistence, and `:streamGenerateContent` inference always align:
 * - Strips trailing slashes and accidentally pasted `/models` suffixes
 * - Appends `/v1beta` unless the path already ends with `/v1`, `/v1beta`, or `/v1alpha`
 * - Leaves full `:streamGenerateContent` / `:generateContent` endpoints intact
 */
export function normalizeGeminiBaseUrl(rawUrl?: string): string {
  const raw = rawUrl?.trim();
  if (!raw) {
    return DEFAULT_GEMINI_BASE_URL;
  }

  let trimmed = raw.replace(/\/+$/, '');
  if (/:(?:streamGenerateContent|generateContent)$/i.test(trimmed)) {
    return trimmed;
  }

  if (/\/models$/i.test(trimmed)) {
    trimmed = trimmed.slice(0, -'/models'.length).replace(/\/+$/, '');
  }

  if (trimmed.length === 0) {
    return DEFAULT_GEMINI_BASE_URL;
  }

  if (/\/v1(?:beta|alpha)?$/i.test(trimmed)) {
    return trimmed;
  }

  return `${trimmed}/v1beta`;
}

/**
 * Scrubs raw API keys, provider-masked key fragments (e.g. OpenAI 401
 * `sk-96b2f***********************31d8`, Anthropic `sk-ant-...`, Google `AIza...`),
 * Bearer tokens, and sensitive query parameters from outbound error strings.
 */
export function redactKeyFragments(text: string): string {
  if (!text) {
    return text;
  }
  let cleaned = redactSnapshotUrl(text);
  cleaned = cleaned.replace(/(?<![A-Za-z0-9_-])sk-[A-Za-z0-9*_-]{8,}/g, '[REDACTED]');
  cleaned = cleaned.replace(/(?<![A-Za-z0-9_-])AIza[0-9A-Za-z*_-]{12,}/g, '[REDACTED]');
  cleaned = cleaned.replace(
    /\b(Bearer|Basic|Token)\s+(?!\[REDACTED\])[A-Za-z0-9*_.~+/-]{12,}=*/gi,
    '$1 [REDACTED]'
  );
  return cleaned;
}
