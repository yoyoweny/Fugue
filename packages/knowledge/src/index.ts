export {
  buildContextualHeader,
  buildContextualText,
  chunkMarkdownDocument,
  estimateTextTokens,
  type ChunkDocumentContext,
  type ChunkedDocumentResult,
  type ChunkerOptions,
  type ParsedSection,
  type StructuredChunk
} from './chunker.js';

export {
  cosineSimilarity,
  EmbeddingProviderError,
  embedSingleQuery,
  GeminiEmbeddingProvider,
  HashEmbeddingProvider,
  HttpRerankerProvider,
  l2Normalize,
  OpenAICompatEmbeddingProvider,
  quantizeInt8,
  type EmbeddingProvider,
  type FetchLike,
  type FetchRequestInit,
  type GeminiEmbeddingOptions,
  type HashEmbeddingProviderOptions,
  type HttpRerankerOptions,
  type OpenAICompatEmbeddingOptions,
  type QuantizedInt8Vector,
  type RerankCandidate,
  type RerankResult,
  type RerankerProvider
} from './embedding.js';

export {
  extractDocumentTextFromBuffer,
  extractDocxText,
  extractHtmlText,
  extractPdfText,
  type ExtractedDocumentResult
} from './extractors.js';

export {
  DEFAULT_KNN_WORKER_THRESHOLD_VECTORS,
  DEFAULT_MAX_VECTOR_CACHE_BYTES,
  escapeFts5Phrase,
  extractFts5QueryTerms,
  InProcessBlobVectorIndex,
  SqliteKnowledgeStore,
  type CandidateDocumentFilter,
  type CatalogCollectionSummary,
  type CatalogDocumentSummary,
  type CreateCollectionInput,
  type ExtractedQueryTerms,
  type HydratedChunkRow,
  type InProcessBlobVectorIndexOptions,
  type InsertDocumentTransactionParams,
  type InsertDocumentTransactionResult,
  type KnowledgeSectionContent,
  type LexicalSearchHit,
  type ListCollectionsFilter,
  type ListDocumentsOptions,
  type ReadSectionOptions,
  type SqliteKnowledgeStoreOptions,
  type VectorIndexBackend,
  type VectorIndexCacheStats,
  type VectorQuantizationMode,
  type VectorSearchResult,
  type VectorUpsertEntry
} from './store.js';

export {
  KnnWorkerPool,
  scanQuantizedSlicesInThread,
  type KnnWorkerScanHit,
  type KnnWorkerScanRequest,
  type QuantizedSliceTransfer
} from './knn-worker-pool.js';

export {
  computeContentSha256,
  deriveStableLineageId,
  KnowledgeIngestionPipeline,
  suggestNextDocumentVersion,
  type IngestDocumentInput,
  type IngestDocumentResult,
  type KnowledgeIngestionPipelineOptions
} from './ingestion.js';

export {
  SqliteTemporalKnowledgeEngine,
  type LineageVersionComparison,
  type SqliteTemporalKnowledgeEngineOptions,
  type TemporalKnowledgeEngine,
  type TemporalKnowledgeQuery,
  type VersionSectionDiff
} from './engine.js';

export {
  createKbHistoryTool,
  createKbReadSectionTool,
  createKbSearchTool,
  createKnowledgeTools,
  createKnowledgeToolsForTrustDomain,
  resolveEffectiveClearanceTiers,
  type KnowledgeToolBindingOptions,
  type TrustDomainKnowledgeToolOptions
} from './kb-tools.js';
