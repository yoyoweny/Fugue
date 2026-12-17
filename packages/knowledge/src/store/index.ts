export { SqliteKnowledgeStore } from './knowledge-store.js';
export { escapeFts5Phrase, extractFts5QueryTerms } from './search-queries.js';
export {
  DEFAULT_KNN_WORKER_THRESHOLD_VECTORS,
  DEFAULT_MAX_VECTOR_CACHE_BYTES,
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
} from './types.js';
export { InProcessBlobVectorIndex } from './vector-index.js';
