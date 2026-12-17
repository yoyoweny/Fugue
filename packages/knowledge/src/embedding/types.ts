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
