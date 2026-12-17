import {
  EmbeddingProviderError,
  type FetchLike,
  type RerankCandidate,
  type RerankResult,
  type RerankerProvider
} from './types.js';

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
