import {
  EmbeddingProviderError,
  l2Normalize,
  type EmbeddingProvider,
  type FetchLike
} from './types.js';

export interface OpenAICompatEmbeddingOptions {
  modelId: string;
  dimensions: number;
  baseUrl?: string;
  apiKey?: string;
  /** Async batch size per HTTP request (default: 32 per architecture spec). */
  batchSize?: number;
  /** Optional custom fetch implementation for offline tests or custom transports. */
  fetchImpl?: FetchLike;
  /** Extra HTTP headers merged into every request. */
  headers?: Record<string, string>;
  /** Include `dimensions` in the request JSON payload when supported by endpoint. */
  sendDimensionsParam?: boolean;
}

interface OpenAIEmbeddingDataItem {
  index?: number;
  embedding?: unknown;
}

interface OpenAIEmbeddingResponse {
  data?: OpenAIEmbeddingDataItem[];
}

const DEFAULT_EMBEDDING_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_BATCH_SIZE = 32;

/**
 * OpenAI-compatible HTTP Embedding provider (works with OpenAI, enterprise BGE/vLLM/TEI
 * gateways, Ollama, etc.) with async batching (default batchSize=32) and injectable fetchImpl.
 */
export class OpenAICompatEmbeddingProvider implements EmbeddingProvider {
  readonly modelId: string;
  readonly dimensions: number;
  private readonly endpointUrl: string;
  private readonly apiKey?: string;
  private readonly batchSize: number;
  private readonly fetchImpl: FetchLike;
  private readonly extraHeaders: Record<string, string>;
  private readonly sendDimensionsParam: boolean;

  constructor(options: OpenAICompatEmbeddingOptions) {
    if (!Number.isInteger(options.dimensions) || options.dimensions <= 0) {
      throw new RangeError(`dimensions must be a positive integer, got ${options.dimensions}`);
    }
    const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    if (!Number.isInteger(batchSize) || batchSize <= 0) {
      throw new RangeError(`batchSize must be a positive integer, got ${batchSize}`);
    }

    this.modelId = options.modelId;
    this.dimensions = options.dimensions;
    const base = (options.baseUrl ?? DEFAULT_EMBEDDING_BASE_URL).replace(/\/+$/, '');
    this.endpointUrl = base.endsWith('/embeddings') ? base : `${base}/embeddings`;
    this.apiKey = options.apiKey;
    this.batchSize = batchSize;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.extraHeaders = { ...(options.headers ?? {}) };
    this.sendDimensionsParam = options.sendDimensionsParam ?? false;
  }

  async embedTexts(texts: readonly string[], signal?: AbortSignal): Promise<Float32Array[]> {
    if (texts.length === 0) {
      return [];
    }

    const allVectors: Float32Array[] = [];

    for (let offset = 0; offset < texts.length; offset += this.batchSize) {
      if (signal?.aborted) {
        throw new EmbeddingProviderError('Embedding request was aborted.');
      }

      const batch = texts.slice(offset, offset + this.batchSize);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...this.extraHeaders
      };
      if (this.apiKey && this.apiKey.length > 0 && !headers['Authorization']) {
        headers['Authorization'] = `Bearer ${this.apiKey}`;
      }

      const payload: Record<string, unknown> = {
        model: this.modelId,
        input: batch
      };
      if (this.sendDimensionsParam) {
        payload['dimensions'] = this.dimensions;
      }

      const response = await this.fetchImpl(this.endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal
      });

      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        throw new EmbeddingProviderError(
          `Embedding endpoint HTTP ${response.status} for model "${this.modelId}"`,
          response.status,
          bodyText
        );
      }

      const json = (await response.json()) as OpenAIEmbeddingResponse;
      if (!Array.isArray(json.data) || json.data.length !== batch.length) {
        throw new EmbeddingProviderError(
          `Embedding response count mismatch: expected ${batch.length}, got ${Array.isArray(json.data) ? json.data.length : 'non-array'}.`
        );
      }

      const sorted = [...json.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      for (const item of sorted) {
        if (!Array.isArray(item.embedding)) {
          throw new EmbeddingProviderError('Embedding response item missing numeric embedding array.');
        }
        const rawNums = item.embedding as unknown[];
        if (rawNums.length !== this.dimensions) {
          throw new EmbeddingProviderError(
            `Embedding dimension mismatch: expected ${this.dimensions}, got ${rawNums.length}.`
          );
        }
        const f32 = new Float32Array(this.dimensions);
        for (let d = 0; d < this.dimensions; d += 1) {
          const val = rawNums[d];
          if (typeof val !== 'number' || !Number.isFinite(val)) {
            throw new EmbeddingProviderError(`Invalid non-finite embedding value at dim ${d}.`);
          }
          f32[d] = val;
        }
        allVectors.push(l2Normalize(f32));
      }
    }

    return allVectors;
  }
}

export interface GeminiEmbeddingOptions {
  /** Gemini embedding model ID (e.g. `'text-embedding-004'`, `'gemini-embedding-001'`). */
  modelId?: string;
  /** Output vector dimensions (default: 768). */
  dimensions?: number;
  /** Gemini API base URL (default: `'https://generativelanguage.googleapis.com/v1beta'`). */
  baseUrl?: string;
  /** Google AI / Gemini API key (sent strictly via `x-goog-api-key` header, never in URL query). */
  apiKey: string;
  /** Async batch size per `:batchEmbedContents` request (default: 32). */
  batchSize?: number;
  /** Optional custom fetch implementation for offline tests. */
  fetchImpl?: FetchLike;
  /** Extra HTTP headers merged into every request. */
  headers?: Record<string, string>;
}

interface GeminiEmbedContentResponse {
  embedding?: { values?: unknown };
  embeddings?: Array<{ values?: unknown }>;
}

const DEFAULT_GEMINI_EMBEDDING_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_GEMINI_EMBEDDING_MODEL = 'text-embedding-004';
const DEFAULT_GEMINI_EMBEDDING_DIM = 768;

/**
 * Native Google Gemini Embedding provider calling `:embedContent` / `:batchEmbedContents`
 * with L2-normalized Float32 outputs and `x-goog-api-key` authentication.
 */
export class GeminiEmbeddingProvider implements EmbeddingProvider {
  readonly modelId: string;
  readonly dimensions: number;
  private readonly baseUrl: string;
  private readonly modelResource: string;
  private readonly apiKey: string;
  private readonly batchSize: number;
  private readonly fetchImpl: FetchLike;
  private readonly extraHeaders: Record<string, string>;

  constructor(options: GeminiEmbeddingOptions) {
    const dimensions = options.dimensions ?? DEFAULT_GEMINI_EMBEDDING_DIM;
    if (!Number.isInteger(dimensions) || dimensions <= 0) {
      throw new RangeError(`dimensions must be a positive integer, got ${dimensions}`);
    }
    const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    if (!Number.isInteger(batchSize) || batchSize <= 0) {
      throw new RangeError(`batchSize must be a positive integer, got ${batchSize}`);
    }
    const trimmedKey = options.apiKey.trim();
    if (trimmedKey.length === 0) {
      throw new EmbeddingProviderError('GeminiEmbeddingProvider requires a non-empty apiKey.');
    }

    const rawModel = (options.modelId?.trim() || DEFAULT_GEMINI_EMBEDDING_MODEL).replace(
      /^models\//,
      ''
    );
    this.modelId = rawModel;
    this.modelResource = `models/${rawModel}`;
    this.dimensions = dimensions;
    this.baseUrl = (options.baseUrl?.trim() || DEFAULT_GEMINI_EMBEDDING_BASE_URL).replace(
      /\/+$/,
      ''
    );
    this.apiKey = trimmedKey;
    this.batchSize = batchSize;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.extraHeaders = { ...(options.headers ?? {}) };
  }

  private toNormalizedVector(rawValues: unknown): Float32Array {
    if (!Array.isArray(rawValues)) {
      throw new EmbeddingProviderError('Gemini embedding response missing numeric values array.');
    }
    if (rawValues.length !== this.dimensions) {
      throw new EmbeddingProviderError(
        `Gemini embedding dimension mismatch: expected ${this.dimensions}, got ${rawValues.length}.`
      );
    }
    const f32 = new Float32Array(this.dimensions);
    for (let d = 0; d < this.dimensions; d += 1) {
      const val = rawValues[d];
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new EmbeddingProviderError(`Invalid non-finite Gemini embedding value at dim ${d}.`);
      }
      f32[d] = val;
    }
    return l2Normalize(f32);
  }

  async embedQuery(query: string, signal?: AbortSignal): Promise<Float32Array> {
    if (signal?.aborted) {
      throw new EmbeddingProviderError('Gemini embedding request was aborted.');
    }
    const endpointUrl = `${this.baseUrl}/${this.modelResource}:embedContent`;
    const response = await this.fetchImpl(endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': this.apiKey,
        ...this.extraHeaders
      },
      body: JSON.stringify({
        model: this.modelResource,
        content: { parts: [{ text: query }] },
        outputDimensionality: this.dimensions
      }),
      signal
    });
    if (!response.ok) {
      const bodyText = await response.text().catch(() => '');
      throw new EmbeddingProviderError(
        `Gemini embedding endpoint HTTP ${response.status} for model "${this.modelId}"`,
        response.status,
        bodyText
      );
    }
    const json = (await response.json()) as GeminiEmbedContentResponse;
    return this.toNormalizedVector(json.embedding?.values);
  }

  async embedTexts(texts: readonly string[], signal?: AbortSignal): Promise<Float32Array[]> {
    if (texts.length === 0) {
      return [];
    }
    if (texts.length === 1) {
      const only = texts[0];
      return only !== undefined ? [await this.embedQuery(only, signal)] : [];
    }

    const allVectors: Float32Array[] = [];
    for (let offset = 0; offset < texts.length; offset += this.batchSize) {
      if (signal?.aborted) {
        throw new EmbeddingProviderError('Gemini embedding request was aborted.');
      }
      const batch = texts.slice(offset, offset + this.batchSize);
      const endpointUrl = `${this.baseUrl}/${this.modelResource}:batchEmbedContents`;
      const response = await this.fetchImpl(endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
          ...this.extraHeaders
        },
        body: JSON.stringify({
          requests: batch.map((text) => ({
            model: this.modelResource,
            content: { parts: [{ text }] },
            outputDimensionality: this.dimensions
          }))
        }),
        signal
      });
      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        throw new EmbeddingProviderError(
          `Gemini batch embedding HTTP ${response.status} for model "${this.modelId}"`,
          response.status,
          bodyText
        );
      }
      const json = (await response.json()) as GeminiEmbedContentResponse;
      if (!Array.isArray(json.embeddings) || json.embeddings.length !== batch.length) {
        throw new EmbeddingProviderError(
          `Gemini batch embedding count mismatch: expected ${batch.length}, got ${Array.isArray(json.embeddings) ? json.embeddings.length : 'non-array'}.`
        );
      }
      for (const item of json.embeddings) {
        allVectors.push(this.toNormalizedVector(item.values));
      }
    }
    return allVectors;
  }
}
