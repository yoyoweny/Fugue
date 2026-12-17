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
  buildAnthropicMessagesUrl,
  buildAnthropicRequestBody,
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_ANTHROPIC_VERSION
} from './anthropic/request-builder.js';
import { parseAnthropicSseStream } from './anthropic/stream-parser.js';
import { redactKeyFragments } from './url-utils.js';

export interface AnthropicAdapterOptions {
  auth: AuthStrategy;
  /** Default API base URL (defaults to 'https://api.anthropic.com'). */
  baseUrl?: string;
  /** Anthropic API version header value (defaults to '2023-06-01'). */
  anthropicVersion?: string;
  /** Optional injectable fetch implementation for offline tests or custom transports. */
  fetchImpl?: FetchLike;
  /** Optional default headers merged into every outbound request. */
  defaultHeaders?: Record<string, string>;
  /** Optional Extended Thinking budget_tokens when enabled on thinking-capable models. */
  thinkingBudgetTokens?: number;
}

/**
 * Anthropic Messages API (`/v1/messages`) streaming adapter with:
 * - Deterministic Prompt Caching breakpoints (`cache_control: { type: 'ephemeral' }`)
 *   on cacheable `systemSegments` and the final sanitized tool definition
 * - Lossless Extended Thinking (`thinking` + `signature` / `redacted_thinking`) round-tripping
 * - Context overflow detection (`ContextOverflowError`)
 */
export class AnthropicAdapter implements ModelProviderAdapter {
  readonly family = 'anthropic' as const;

  private readonly auth: AuthStrategy;
  private readonly baseUrl?: string;
  private readonly anthropicVersion: string;
  private readonly fetchImpl: FetchLike;
  private readonly defaultHeaders: Record<string, string>;
  private readonly thinkingBudgetTokens?: number;

  constructor(options: AnthropicAdapterOptions) {
    this.auth = options.auth;
    this.baseUrl = options.baseUrl;
    this.anthropicVersion = options.anthropicVersion ?? DEFAULT_ANTHROPIC_VERSION;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.defaultHeaders = options.defaultHeaders ? { ...options.defaultHeaders } : {};
    this.thinkingBudgetTokens = options.thinkingBudgetTokens;
  }

  async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
    const url = buildAnthropicMessagesUrl(
      this.baseUrl ?? request.model.baseUrl ?? DEFAULT_ANTHROPIC_BASE_URL
    );

    const authHeaders = await this.auth.resolveHeaders();
    const requestHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'anthropic-version': this.anthropicVersion,
      ...this.defaultHeaders,
      ...authHeaders
    };

    const requestBody = buildAnthropicRequestBody(request, this.thinkingBudgetTokens);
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
          `Anthropic context overflow (HTTP ${response.status}): ${summary}`,
          response.status,
          errorBody
        );
      }
      throw new ProviderHttpError(
        `Anthropic request failed (HTTP ${response.status}): ${summary}`,
        response.status,
        errorBody
      );
    }

    await assertValidSseResponseHeaders(response, 'Anthropic');

    if (!response.body) {
      throw new Error('Anthropic returned an empty response body for streaming request');
    }

    yield* parseAnthropicSseStream(response.body, request.signal);
  }
}
