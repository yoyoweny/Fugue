import type {
  AccessClearanceTier,
  KnowledgeChunkHit,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope,
  TemporalDocStatus
} from '@fugue/protocol';
import {
  embedSingleQuery,
  type EmbeddingProvider,
  type RerankerProvider
} from '../embedding.js';
import type {
  KnowledgeSectionContent,
  ReadSectionOptions,
  SqliteKnowledgeStore
} from '../store.js';
import {
  buildTier0CatalogMap,
  compareLineageVersions,
  DEFAULT_CATALOG_MAX_TOKENS
} from './catalog-and-diff.js';
import { executeHybridRetrieval } from './retrieval-pipeline.js';
import type {
  LineageVersionComparison,
  SqliteTemporalKnowledgeEngineOptions,
  TemporalKnowledgeEngine,
  TemporalKnowledgeQuery
} from './types.js';

const DEFAULT_CHANNEL_TOP_K = 30;
const DEFAULT_TOP_K = 6;
const DEFAULT_RERANK_POOL_SIZE = 20;
const DEFAULT_RRF_K = 60;
const DEFAULT_QUERY_CACHE_SIZE = 128;

/**
 * Online temporal hybrid knowledge retrieval engine combining:
 * 1. Hard SQL pre-filtering (global+project workspace isolation, clearance ACL, temporal routing)
 * 2. Dual-channel parallel recall (SQLite FTS5 BM25 Top-30 + vector cosine KNN Top-30)
 * 3. Reciprocal Rank Fusion (RRF via @fugue/protocol computeRrfScore) + optional Reranker
 * 4. Lossless section expansion (`readSection`), lineage timeline & diff, and compact Tier-0 catalog map.
 */
export class SqliteTemporalKnowledgeEngine implements TemporalKnowledgeEngine {
  private readonly store: SqliteKnowledgeStore;
  private embedder: EmbeddingProvider;
  private readonly reranker?: RerankerProvider;
  private readonly channelTopK: number;
  private readonly defaultTopK: number;
  private readonly rerankPoolSize: number;
  private readonly defaultRrfK: number;
  private readonly defaultLexicalWeight: number;
  private readonly defaultVectorWeight: number;
  private readonly queryCacheMaxSize: number;
  private readonly queryCache = new Map<string, Float32Array>();

  constructor(options: SqliteTemporalKnowledgeEngineOptions) {
    this.store = options.store;
    this.embedder = options.embedder;
    this.reranker = options.reranker;
    this.channelTopK = Math.max(1, Math.floor(options.channelTopK ?? DEFAULT_CHANNEL_TOP_K));
    this.defaultTopK = Math.max(1, Math.floor(options.defaultTopK ?? DEFAULT_TOP_K));
    this.rerankPoolSize = Math.max(
      1,
      Math.floor(options.rerankPoolSize ?? DEFAULT_RERANK_POOL_SIZE)
    );
    this.defaultRrfK = options.defaultRrfK ?? DEFAULT_RRF_K;
    this.defaultLexicalWeight = options.defaultLexicalWeight ?? 1.0;
    this.defaultVectorWeight = options.defaultVectorWeight ?? 1.0;
    this.queryCacheMaxSize = Math.max(
      0,
      Math.floor(options.queryCacheSize ?? DEFAULT_QUERY_CACHE_SIZE)
    );
  }

  getEmbedder(): EmbeddingProvider {
    return this.embedder;
  }

  setEmbedder(embedder: EmbeddingProvider): void {
    this.embedder = embedder;
    this.queryCache.clear();
  }

  clearQueryCache(): void {
    this.queryCache.clear();
  }

  private async embedQueryCached(query: string, signal?: AbortSignal): Promise<Float32Array> {
    const cacheKey = `${this.embedder.modelId}::${query}`;
    const cached = this.queryCache.get(cacheKey);
    if (cached) {
      this.queryCache.delete(cacheKey);
      this.queryCache.set(cacheKey, cached);
      return cached;
    }
    const vec = await embedSingleQuery(this.embedder, query, signal);
    if (this.queryCacheMaxSize > 0) {
      if (this.queryCache.size >= this.queryCacheMaxSize) {
        const oldestKey = this.queryCache.keys().next().value;
        if (oldestKey !== undefined) {
          this.queryCache.delete(oldestKey);
        }
      }
      this.queryCache.set(cacheKey, vec);
    }
    return vec;
  }

  async search(params: TemporalKnowledgeQuery): Promise<KnowledgeChunkHit[]> {
    return executeHybridRetrieval(
      {
        store: this.store,
        reranker: this.reranker,
        channelTopK: this.channelTopK,
        defaultTopK: this.defaultTopK,
        rerankPoolSize: this.rerankPoolSize,
        defaultRrfK: this.defaultRrfK,
        defaultLexicalWeight: this.defaultLexicalWeight,
        defaultVectorWeight: this.defaultVectorWeight,
        embedQueryCached: (query, signal) => this.embedQueryCached(query, signal)
      },
      params
    );
  }

  async getLineageHistory(
    lineageId: string,
    allowedTiers: AccessClearanceTier[],
    projectId?: string
  ): Promise<KnowledgeDocumentMeta[]> {
    return this.store.getLineageDocuments(lineageId, allowedTiers, projectId);
  }

  async readSection(
    docId: string,
    sectionId: string,
    options?: ReadSectionOptions
  ): Promise<KnowledgeSectionContent | undefined> {
    return this.store.getSection(docId, sectionId, options);
  }

  async compareVersions(
    lineageId: string,
    fromDocId: string,
    toDocId: string,
    allowedTiers: readonly AccessClearanceTier[],
    projectId?: string
  ): Promise<LineageVersionComparison | undefined> {
    return compareLineageVersions(
      this.store,
      lineageId,
      fromDocId,
      toDocId,
      allowedTiers,
      projectId
    );
  }

  /**
   * Generates a compact (~200-400 token), deterministic Tier-0 Knowledge Base Catalog Map
   * showing only active documents visible to `(projectId, allowedTiers)` with zero ACL leakage.
   */
  async buildCatalogMap(
    projectId: string,
    allowedTiers: readonly AccessClearanceTier[],
    maxTokens = DEFAULT_CATALOG_MAX_TOKENS
  ): Promise<string> {
    return buildTier0CatalogMap(this.store, projectId, allowedTiers, maxTokens);
  }

  async listCollections(filter?: {
    scope?: KnowledgeScope;
    projectId?: string;
  }): Promise<KnowledgeCollection[]> {
    return this.store.listCollections(filter);
  }

  async listDocuments(
    collectionId: string,
    options?: {
      status?: TemporalDocStatus;
      allowedTiers?: readonly AccessClearanceTier[];
    }
  ): Promise<KnowledgeDocumentMeta[]> {
    return this.store.listDocuments(collectionId, options);
  }

  async deleteDocument(docId: string): Promise<boolean> {
    return this.store.deleteDocument(docId);
  }

  async deleteCollection(collectionId: string): Promise<boolean> {
    return this.store.deleteCollection(collectionId);
  }
}
