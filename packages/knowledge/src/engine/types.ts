import type {
  AccessClearanceTier,
  KnowledgeChunkHit,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope
} from '@fugue/protocol';
import type { EmbeddingProvider, RerankerProvider } from '../embedding.js';
import type {
  KnowledgeSectionContent,
  ListCollectionsFilter,
  ListDocumentsOptions,
  ReadSectionOptions,
  SqliteKnowledgeStore
} from '../store.js';

export interface TemporalKnowledgeQuery {
  projectId: string;
  query: string;
  allowedTiers: AccessClearanceTier[];
  scope?: KnowledgeScope;
  lineageId?: string;
  asOfDate?: string;
  topK?: number;
  lexicalWeight?: number;
  vectorWeight?: number;
  rrfK?: number;
  signal?: AbortSignal;
}

export interface VersionSectionDiff {
  sectionPath: string;
  changeType: 'added' | 'removed' | 'modified';
  fromSectionId?: string;
  toSectionId?: string;
  fromSnippet?: string;
  toSnippet?: string;
}

export interface LineageVersionComparison {
  lineageId: string;
  fromDoc: KnowledgeDocumentMeta;
  toDoc: KnowledgeDocumentMeta;
  sectionDiffs: VersionSectionDiff[];
}

export interface TemporalKnowledgeEngine {
  search(params: TemporalKnowledgeQuery): Promise<KnowledgeChunkHit[]>;
  getLineageHistory(
    lineageId: string,
    allowedTiers: AccessClearanceTier[],
    projectId?: string
  ): Promise<KnowledgeDocumentMeta[]>;
  readSection?(
    docId: string,
    sectionId: string,
    options?: ReadSectionOptions
  ): Promise<KnowledgeSectionContent | undefined>;
  buildCatalogMap?(
    projectId: string,
    allowedTiers: readonly AccessClearanceTier[],
    maxTokens?: number
  ): Promise<string>;
  compareVersions?(
    lineageId: string,
    fromDocId: string,
    toDocId: string,
    allowedTiers: readonly AccessClearanceTier[],
    projectId?: string
  ): Promise<LineageVersionComparison | undefined>;
  listCollections?(filter?: ListCollectionsFilter): Promise<KnowledgeCollection[]>;
  listDocuments?(
    collectionId: string,
    options?: ListDocumentsOptions
  ): Promise<KnowledgeDocumentMeta[]>;
  deleteDocument?(docId: string): Promise<boolean>;
  deleteCollection?(collectionId: string): Promise<boolean>;
}

export interface SqliteTemporalKnowledgeEngineOptions {
  store: SqliteKnowledgeStore;
  embedder: EmbeddingProvider;
  reranker?: RerankerProvider;
  /** Candidate pool fetched from each retrieval channel before RRF fusion (default: 30). */
  channelTopK?: number;
  /** Default final number of chunks returned by search() (default: 6). */
  defaultTopK?: number;
  /** Number of top RRF candidates passed to optional cross-encoder reranker (default: 20). */
  rerankPoolSize?: number;
  /** Default RRF smoothing constant k (default: 60). */
  defaultRrfK?: number;
  /** Default RRF lexical weight w_lex (default: 1.0). */
  defaultLexicalWeight?: number;
  /** Default RRF vector weight w_vec (default: 1.0). */
  defaultVectorWeight?: number;
  /** Maximum query vectors kept in local LRU cache (default: 128). */
  queryCacheSize?: number;
}
