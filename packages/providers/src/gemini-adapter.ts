import {
  ContextOverflowError,
  type AuthStrategy,
  type InferenceRequest,
  type ModelProviderAdapter,
  type ProviderStreamChunk
} from '@fugue/protocol';
import {
  assertValidSseResponseHeaders,
  extractErrorSummary,
  isContextOverflowResponse,
  ProviderHttpError,
  redactSnapshotHeaders,
  redactSnapshotUrl,
  type FetchLike,
  type FetchRequestInit
} from './adapter-utils.js';
import {
  buildGeminiRequestBody,
  buildGeminiStreamUrl
} from './gemini/request-builder.js';
import { parseGeminiSseStream } from './gemini/stream-parser.js';
import { redactKeyFragments } from './url-utils.js';

export interface GeminiAdapterOptions {
  /** Optional auth strategy (e.g. `ApiKeyAuth` with `x-goog-api-key` header). */
  auth?: AuthStrategy;
  /** Default API base URL (defaults to 'https://generativelanguage.googleapis.com/v1beta'). */
  baseUrl?: string;
  /** Optional API key passed via `?key=` query parameter (redacted in `request_snapshot`). */
  apiKeyQueryParam?: string;
  /** Optional injectable fetch implementation for offline tests or custom transports. */
  fetchImpl?: FetchLike;
  /** Optional default headers merged into every outbound request. */
  defaultHeaders?: Record<string, string>;
  /** Optional Gemini thinking budget tokens for thinking-capable models. */
  thinkingBudgetTokens?: number;
  /** Whether to request thought summaries in streaming output when thinkingConfig is active. */
  includeThoughts?: boolean;
}

/**
 * Google Gemini native REST API (`/models/{modelId}:streamGenerateContent?alt=sse`)
 * streaming adapter with:
 * - Deterministic `systemInstruction` and sanitized `functionDeclarations`
 * - Lossless `thought: true` + `thoughtSignature` multi-turn round-tripping
 * - `usageMetadata` cache & reasoning token extraction
 * - URL `?key=` and `x-goog-api-key` redaction in `request_snapshot`
 * - Context overflow detection (`ContextOverflowError`)
 */
export class GeminiAdapter implements ModelProviderAdapter {
  readonly family = 'gemini' as const;

  private readonly auth?: AuthStrategy;
  private readonly baseUrl?: string;
  private readonly apiKeyQueryParam?: string;
  private readonly fetchImpl: FetchLike;
  private readonly defaultHeaders: Record<string, string>;
  private readonly thinkingBudgetTokens?: number;
  private readonly includeThoughts?: boolean;

  constructor(options: GeminiAdapterOptions) {
    this.auth = options.auth;
    this.baseUrl = options.baseUrl;
    this.apiKeyQueryParam = options.apiKeyQueryParam;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.defaultHeaders = options.defaultHeaders ? { ...options.defaultHeaders } : {};
    this.thinkingBudgetTokens = options.thinkingBudgetTokens;
    this.includeThoughts = options.includeThoughts;
  }

  async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
    const url = buildGeminiStreamUrl(
      this.baseUrl ?? request.model.baseUrl,
      request.model.id,
      this.apiKeyQueryParam
    );

    const authHeaders = this.auth ? await this.auth.resolveHeaders() : {};
    const requestHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...this.defaultHeaders,
      ...authHeaders
    };

    const requestBody = buildGeminiRequestBody(request, {
      thinkingBudgetTokens: this.thinkingBudgetTokens,
      includeThoughts: this.includeThoughts
    });
    const serializedBody = JSON.stringify(requestBody);

    yield {
      type: 'request_snapshot',
      url: redactSnapshotUrl(url),
      headers: redactSnapshotHeaders(requestHeaders),
      body: JSON.parse(serializedBody) as Record<string, unknown>
    };

    const init: FetchRequestInit = {
      method: 'POST',
      headers: requestHeaders,
      body: serializedBody
    };
    if (request.signal !== undefined) {
      init.signal = request.signal;
    }

    const response = await this.fetchImpl(url, init);

    if (!response.ok) {
      const rawErrorBody = await response.text().catch(() => '');
      const errorBody = redactKeyFragments(rawErrorBody);
      const summary = redactKeyFragments(
        extractErrorSummary(errorBody, response.statusText || 'HTTP error')
      );
      if (isContextOverflowResponse(response.status, errorBody)) {
        throw new ContextOverflowError(
          `Gemini context overflow (HTTP ${response.status}): ${summary}`,
          response.status,
          errorBody
        );
      }
      throw new ProviderHttpError(
        `Gemini request failed (HTTP ${response.status}): ${summary}`,
        response.status,
        errorBody
      );
    }

    await assertValidSseResponseHeaders(response, 'Gemini');

    if (!response.body) {
      throw new Error('Gemini returned an empty response body for streaming request');
    }

    yield* parseGeminiSseStream(response.body, request.signal);
  }
}
