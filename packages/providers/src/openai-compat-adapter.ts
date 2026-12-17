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
  buildCompletionsUrl,
  buildOpenAICompatRequestBody
} from './openai-compat/request-builder.js';
import { parseOpenAICompatSseStream } from './openai-compat/stream-parser.js';
import { redactKeyFragments } from './url-utils.js';

export { isContextOverflowResponse, ProviderHttpError, type FetchLike, type FetchRequestInit };

export interface OpenAICompatAdapterOptions {
  auth: AuthStrategy;
  /** Default API base URL used when `request.model.baseUrl` is unset. */
  baseUrl?: string;
  /** Optional injectable fetch implementation for offline tests or custom transports. */
  fetchImpl?: FetchLike;
  /** Optional default headers merged into every outbound request. */
  defaultHeaders?: Record<string, string>;
}

/**
 * OpenAI-compatible `/chat/completions` streaming adapter covering OpenAI,
 * DeepSeek, Qwen, GLM, MiniMax, and compatible gateways.
 */
export class OpenAICompatAdapter implements ModelProviderAdapter {
  readonly family = 'openai-compat' as const;

  private readonly auth: AuthStrategy;
  private readonly baseUrl?: string;
  private readonly fetchImpl: FetchLike;
  private readonly defaultHeaders: Record<string, string>;

  constructor(options: OpenAICompatAdapterOptions) {
    this.auth = options.auth;
    this.baseUrl = options.baseUrl;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.defaultHeaders = options.defaultHeaders ? { ...options.defaultHeaders } : {};
  }

  async *streamInference(request: InferenceRequest): AsyncIterable<ProviderStreamChunk> {
    const url = buildCompletionsUrl(this.baseUrl ?? request.model.baseUrl);

    const authHeaders = await this.auth.resolveHeaders();
    const requestHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...this.defaultHeaders,
      ...authHeaders
    };

    const requestBody = buildOpenAICompatRequestBody(request);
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
          `Provider context overflow (HTTP ${response.status}): ${summary}`,
          response.status,
          errorBody
        );
      }
      throw new ProviderHttpError(
        `Provider request failed (HTTP ${response.status}): ${summary}`,
        response.status,
        errorBody
      );
    }

    await assertValidSseResponseHeaders(response, 'Provider');

    if (!response.body) {
      throw new Error('Provider returned an empty response body for streaming request');
    }

    yield* parseOpenAICompatSseStream(response.body, request.signal);
  }
}
