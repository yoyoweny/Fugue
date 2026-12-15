export interface FetchRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export type FetchLike = (url: string, init?: FetchRequestInit) => Promise<Response>;

export interface EmbeddingProvider {
  readonly modelId: string;
  readonly dimensions: number;
  embedTexts(texts: readonly string[], signal?: AbortSignal): Promise<Float32Array[]>;
  embedQuery?(query: string, signal?: AbortSignal): Promise<Float32Array>;
}

export class EmbeddingProviderError extends Error {
  readonly statusCode?: number;
  readonly responseBody?: string;

  constructor(message: string, statusCode?: number, responseBody?: string) {
    super(message);
    this.name = 'EmbeddingProviderError';
    this.statusCode = statusCode;
    this.responseBody = responseBody;
  }
}

export interface RerankCandidate {
  chunkId: string;
  content: string;
  contextualText: string;
  initialScore: number;
}

export interface RerankResult {
  chunkId: string;
  score: number;
}

export interface RerankerProvider {
  readonly modelId: string;
  rerank(
    query: string,
    candidates: readonly RerankCandidate[],
    topK: number,
    signal?: AbortSignal
  ): Promise<RerankResult[]>;
}

/**
 * L2-normalizes a vector into a unit-length Float32Array (returns zero vector if norm is 0).
 */
export function l2Normalize(vec: ArrayLike<number>): Float32Array {
  const out = new Float32Array(vec.length);
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const v = vec[i] ?? 0;
    sumSq += v * v;
  }
  if (sumSq === 0 || !Number.isFinite(sumSq)) {
    return out;
  }
  const invNorm = 1 / Math.sqrt(sumSq);
  for (let i = 0; i < vec.length; i += 1) {
    out[i] = (vec[i] ?? 0) * invNorm;
  }
  return out;
}

/**
 * Computes cosine similarity in [-1, 1] between two equal-length vectors.
 */
export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA <= 0 || normB <= 0) {
    return 0;
  }
  const sim = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Math.max(-1, Math.min(1, sim));
}

export interface QuantizedInt8Vector {
  data: Int8Array;
  scale: number;
}

/**
 * Symmetric scalar int8 quantization preserving >99% cosine ranking fidelity
 * at 1 byte per dimension (e.g., ~102 MB for 100k x 1024-dim vectors).
 */
export function quantizeInt8(vec: Float32Array): QuantizedInt8Vector {
  const data = new Int8Array(vec.length);
  let maxAbs = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const abs = Math.abs(vec[i] ?? 0);
    if (abs > maxAbs) {
      maxAbs = abs;
    }
  }
  if (maxAbs === 0 || !Number.isFinite(maxAbs)) {
    return { data, scale: 1 };
  }
  const scale = maxAbs / 127;
  const invScale = 127 / maxAbs;
  for (let i = 0; i < vec.length; i += 1) {
    const q = Math.round((vec[i] ?? 0) * invScale);
    data[i] = Math.max(-127, Math.min(127, q));
  }
  return { data, scale };
}

export async function embedSingleQuery(
  provider: EmbeddingProvider,
  query: string,
  signal?: AbortSignal
): Promise<Float32Array> {
  if (provider.embedQuery) {
    const vec = await provider.embedQuery(query, signal);
    return l2Normalize(vec);
  }
  const results = await provider.embedTexts([query], signal);
  const first = results[0];
  if (!first) {
    throw new EmbeddingProviderError('EmbeddingProvider returned an empty result for query.');
  }
  return l2Normalize(first);
}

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

export interface HashEmbeddingProviderOptions {
  modelId?: string;
  dimensions?: number;
  /**
   * Optional synonym clusters mapped to shared latent concept buckets.
   * Useful for deterministic offline tests verifying semantic (non-lexical) recall & RRF fusion.
   */
  synonymGroups?: ReadonlyArray<readonly string[]>;
}

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Pure-memory, zero-network deterministic hash-projection embedding provider.
 * Supports ASCII word/code tokens, CJK unigrams/bigrams/trigrams, and optional
 * synonym-cluster concept projection for offline testing.
 */
export class HashEmbeddingProvider implements EmbeddingProvider {
  readonly modelId: string;
  readonly dimensions: number;
  private readonly synonymGroups: ReadonlyArray<readonly string[]>;

  constructor(options: HashEmbeddingProviderOptions = {}) {
    const dimensions = options.dimensions ?? 128;
    if (!Number.isInteger(dimensions) || dimensions <= 0) {
      throw new RangeError(`dimensions must be a positive integer, got ${dimensions}`);
    }
    this.modelId = options.modelId ?? 'hash-embed-v1';
    this.dimensions = dimensions;
    this.synonymGroups = (options.synonymGroups ?? []).map((group) =>
      group.map((term) => term.toLowerCase().trim()).filter((term) => term.length > 0)
    );
  }

  async embedTexts(texts: readonly string[], signal?: AbortSignal): Promise<Float32Array[]> {
    if (signal?.aborted) {
      throw new EmbeddingProviderError('HashEmbeddingProvider request was aborted.');
    }
    return texts.map((text) => this.project(text));
  }

  private project(text: string): Float32Array {
    const vec = new Float32Array(this.dimensions);
    const normalized = text.toLowerCase().trim();
    if (normalized.length === 0) {
      return vec;
    }

    const addFeature = (feature: string, weight: number): void => {
      // Two independent signed random projections to reduce bucket collisions
      const h1 = fnv1a32(feature, 0x811c9dc5);
      const h2 = fnv1a32(feature, 0x9e3779b9);
      const idx1 = h1 % this.dimensions;
      const sign1 = (h2 & 1) === 0 ? 1 : -1;
      vec[idx1] = (vec[idx1] ?? 0) + sign1 * weight;

      const idx2 = h2 % this.dimensions;
      const sign2 = ((h1 >>> 1) & 1) === 0 ? 1 : -1;
      vec[idx2] = (vec[idx2] ?? 0) + sign2 * (weight * 0.5);
    };

    // 1. ASCII words & compound codes (e.g. SEC-2026-04, iso-27701)
    const asciiMatches = normalized.match(/[a-z0-9]+(?:[-_.][a-z0-9]+)*/g) ?? [];
    for (const token of asciiMatches) {
      addFeature(`w:${token}`, 2.0);
      if (token.includes('-') || token.includes('_') || token.includes('.')) {
        for (const part of token.split(/[-_.]+/)) {
          if (part.length >= 2) {
            addFeature(`p:${part}`, 0.75);
          }
        }
      }
      if (token.length >= 4) {
        for (let i = 0; i <= token.length - 3; i += 1) {
          addFeature(`g3:${token.slice(i, i + 3)}`, 0.45);
        }
      }
    }

    // 2. CJK runs (unigrams, bigrams, trigrams)
    const cjkMatches = normalized.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g) ?? [];
    for (const run of cjkMatches) {
      for (let i = 0; i < run.length; i += 1) {
        const ch = run[i];
        if (ch) {
          addFeature(`c1:${ch}`, 0.55);
        }
        if (i + 2 <= run.length) {
          addFeature(`c2:${run.slice(i, i + 2)}`, 1.8);
        }
        if (i + 3 <= run.length) {
          addFeature(`c3:${run.slice(i, i + 3)}`, 1.25);
        }
      }
    }

    // 3. Optional synonym cluster projection
    for (let g = 0; g < this.synonymGroups.length; g += 1) {
      const group = this.synonymGroups[g];
      if (!group) {
        continue;
      }
      for (const term of group) {
        if (normalized.includes(term)) {
          addFeature(`__syn_cluster_${g}`, 4.5);
          break;
        }
      }
    }

    return l2Normalize(vec);
  }
}

export interface HttpRerankerOptions {
  endpointUrl: string;
  modelId: string;
  apiKey?: string;
  fetchImpl?: FetchLike;
  headers?: Record<string, string>;
}

interface HttpRerankerResponseItem {
  index?: number;
  relevance_score?: number;
  score?: number;
}

interface HttpRerankerResponse {
  results?: HttpRerankerResponseItem[];
  data?: HttpRerankerResponseItem[];
}

/**
 * Optional Cross-Encoder HTTP Reranker client compatible with BGE-Reranker / Jina / Cohere style APIs.
 */
export class HttpRerankerProvider implements RerankerProvider {
  readonly modelId: string;
  private readonly endpointUrl: string;
  private readonly apiKey?: string;
  private readonly fetchImpl: FetchLike;
  private readonly extraHeaders: Record<string, string>;

  constructor(options: HttpRerankerOptions) {
    this.modelId = options.modelId;
    this.endpointUrl = options.endpointUrl;
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
    this.extraHeaders = { ...(options.headers ?? {}) };
  }

  async rerank(
    query: string,
    candidates: readonly RerankCandidate[],
    topK: number,
    signal?: AbortSignal
  ): Promise<RerankResult[]> {
    if (candidates.length === 0 || topK <= 0) {
      return [];
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.extraHeaders
    };
    if (this.apiKey && this.apiKey.length > 0 && !headers['Authorization']) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }

    const response = await this.fetchImpl(this.endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: this.modelId,
        query,
        documents: candidates.map((c) => c.contextualText),
        top_n: Math.min(topK, candidates.length)
      }),
      signal
    });

    if (!response.ok) {
      const bodyText = await response.text().catch(() => '');
      throw new EmbeddingProviderError(
        `Reranker endpoint HTTP ${response.status} for model "${this.modelId}"`,
        response.status,
        bodyText
      );
    }

    const json = (await response.json()) as HttpRerankerResponse;
    const rawItems = json.results ?? json.data;
    if (!Array.isArray(rawItems)) {
      throw new EmbeddingProviderError('Reranker response missing results array.');
    }

    const out: RerankResult[] = [];
    for (const item of rawItems) {
      const idx = item.index;
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= candidates.length) {
        continue;
      }
      const cand = candidates[idx];
      if (!cand) {
        continue;
      }
      const score =
        typeof item.relevance_score === 'number'
          ? item.relevance_score
          : typeof item.score === 'number'
            ? item.score
            : cand.initialScore;
      out.push({ chunkId: cand.chunkId, score });
    }

    out.sort((a, b) => b.score - a.score);
    return out.slice(0, topK);
  }
}
