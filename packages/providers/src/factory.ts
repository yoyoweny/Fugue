import type { AuthStrategy, ModelProfile, ModelProviderAdapter } from '@consumagent/protocol';
import type { FetchLike } from './adapter-utils.js';
import { AnthropicAdapter } from './anthropic-adapter.js';
import { ApiKeyAuth } from './auth.js';
import { GeminiAdapter } from './gemini-adapter.js';
import { OpenAICompatAdapter } from './openai-compat-adapter.js';

export type ProviderAdapterModelTarget = Pick<ModelProfile, 'provider' | 'baseUrl'>;

export interface CreateProviderAdapterOptions {
  /** Explicit authentication strategy (takes precedence over `apiKey`). */
  auth?: AuthStrategy;
  /**
   * Convenience API key string used when `auth` is omitted:
   * - `openai-compat`: `Authorization: Bearer <apiKey>`
   * - `anthropic`: `x-api-key: <apiKey>`
   * - `gemini`: `x-goog-api-key: <apiKey>`
   */
  apiKey?: string;
  /** Optional base URL override (otherwise falls back to `model.baseUrl` then provider default). */
  baseUrl?: string;
  /** Optional injectable fetch implementation for offline tests or custom transports. */
  fetchImpl?: FetchLike;
  /** Optional default headers merged into every outbound request. */
  defaultHeaders?: Record<string, string>;
  /** Optional Anthropic API version header override (default: '2023-06-01'). */
  anthropicVersion?: string;
  /** Optional thinking budget tokens (forwarded to Anthropic/Gemini adapters). */
  thinkingBudgetTokens?: number;
  /** Optional Gemini `?key=` query parameter. */
  apiKeyQueryParam?: string;
  /** Optional Gemini `thinkingConfig.includeThoughts` flag. */
  includeThoughts?: boolean;
}

export interface CreateProviderAdapterInput extends CreateProviderAdapterOptions {
  model: ProviderAdapterModelTarget;
}

function isInputWithModel(
  arg: ProviderAdapterModelTarget | CreateProviderAdapterInput
): arg is CreateProviderAdapterInput {
  return 'model' in arg;
}

/**
 * Unified adapter factory that routes a `ModelProfile` to the matching
 * `OpenAICompatAdapter`, `AnthropicAdapter`, or `GeminiAdapter` based on `model.provider`.
 */
export function createProviderAdapter(
  model: ProviderAdapterModelTarget,
  options?: CreateProviderAdapterOptions
): ModelProviderAdapter;
export function createProviderAdapter(input: CreateProviderAdapterInput): ModelProviderAdapter;
export function createProviderAdapter(
  modelOrInput: ProviderAdapterModelTarget | CreateProviderAdapterInput,
  maybeOptions?: CreateProviderAdapterOptions
): ModelProviderAdapter {
  const model: ProviderAdapterModelTarget = isInputWithModel(modelOrInput)
    ? modelOrInput.model
    : modelOrInput;
  const options: CreateProviderAdapterOptions = isInputWithModel(modelOrInput)
    ? modelOrInput
    : (maybeOptions ?? {});

  const effectiveBaseUrl = options.baseUrl ?? model.baseUrl;

  switch (model.provider) {
    case 'openai-compat': {
      const auth =
        options.auth ?? (options.apiKey !== undefined ? new ApiKeyAuth(options.apiKey) : undefined);
      if (!auth) {
        throw new Error('createProviderAdapter requires auth or apiKey for openai-compat models');
      }
      return new OpenAICompatAdapter({
        auth,
        ...(effectiveBaseUrl !== undefined ? { baseUrl: effectiveBaseUrl } : {}),
        ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.defaultHeaders !== undefined ? { defaultHeaders: options.defaultHeaders } : {})
      });
    }

    case 'anthropic': {
      const auth =
        options.auth ??
        (options.apiKey !== undefined
          ? new ApiKeyAuth(options.apiKey, { headerName: 'x-api-key' })
          : undefined);
      if (!auth) {
        throw new Error('createProviderAdapter requires auth or apiKey for anthropic models');
      }
      return new AnthropicAdapter({
        auth,
        ...(effectiveBaseUrl !== undefined ? { baseUrl: effectiveBaseUrl } : {}),
        ...(options.anthropicVersion !== undefined
          ? { anthropicVersion: options.anthropicVersion }
          : {}),
        ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.defaultHeaders !== undefined ? { defaultHeaders: options.defaultHeaders } : {}),
        ...(options.thinkingBudgetTokens !== undefined
          ? { thinkingBudgetTokens: options.thinkingBudgetTokens }
          : {})
      });
    }

    case 'gemini': {
      const auth =
        options.auth ??
        (options.apiKey !== undefined
          ? new ApiKeyAuth(options.apiKey, { headerName: 'x-goog-api-key' })
          : undefined);
      return new GeminiAdapter({
        ...(auth !== undefined ? { auth } : {}),
        ...(effectiveBaseUrl !== undefined ? { baseUrl: effectiveBaseUrl } : {}),
        ...(options.apiKeyQueryParam !== undefined
          ? { apiKeyQueryParam: options.apiKeyQueryParam }
          : {}),
        ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.defaultHeaders !== undefined ? { defaultHeaders: options.defaultHeaders } : {}),
        ...(options.thinkingBudgetTokens !== undefined
          ? { thinkingBudgetTokens: options.thinkingBudgetTokens }
          : {}),
        ...(options.includeThoughts !== undefined
          ? { includeThoughts: options.includeThoughts }
          : {})
      });
    }

    default: {
      const unsupported: never = model.provider;
      throw new Error(`Unsupported model provider family: ${String(unsupported)}`);
    }
  }
}
