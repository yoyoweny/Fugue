import type { DatabaseSync } from 'node:sqlite';
import type {
  AccessClearanceTier,
  KnowledgeCitation,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope,
  TemporalDocStatus
} from '@fugue/protocol';
import type { ParsedSection, StructuredChunk } from '../chunker.js';

export type SqlBindValue = string | number | bigint | null;

export type VectorQuantizationMode = 'int8' | 'float32';

export const DEFAULT_MAX_VECTOR_CACHE_BYTES = 64 * 1024 * 1024; // 64 MiB strict LRU budget
export const DEFAULT_KNN_WORKER_THRESHOLD_VECTORS = 2_048;
export const DOC_ID_BATCH_SIZE = 500;
export const MAX_FTS_TERMS = 24;

export interface InProcessBlobVectorIndexOptions {
  /** Strict byte-bounded LRU cap for cached Int8 vector slices (default: 64 MiB). */
  maxCacheBytes?: number;
  /** Vector count threshold at or above which async KNN scans offload to worker_threads (default: 2,048). */
  workerThresholdVectors?: number;
  /** Maximum pooled worker threads for large-scope KNN scans. */
  maxWorkers?: number;
}

export interface VectorSearchResult {
  chunkRowid: number;
  similarity: number;
}

export interface VectorUpsertEntry {
  chunkRowid: number;
  vector: Float32Array;
}

export interface VectorIndexCacheStats {
  cachedDocs: number;
  cachedScopes: number;
  cacheHits: number;
  cacheMisses: number;
  cachedBytes?: number;
  maxCacheBytes?: number;
  evictions?: number;
  workerScans?: number;
}

/**
 * Pluggable vector index backend abstraction.
 * Defaults to InProcessBlobVectorIndex (zero native C++ deps over kb_chunks_vec BLOBs);
 * allows future drop-in attachment of sqlite-vec extension without changing engine/ingestion logic.
 */
export interface VectorIndexBackend {
  readonly quantization: VectorQuantizationMode;
  upsertVectors(db: DatabaseSync, entries: readonly VectorUpsertEntry[]): void;
  deleteByDocId(db: DatabaseSync, docId: string): void;
  invalidateAll?(db: DatabaseSync): void;
  close?(): void;
  searchKnn(
    db: DatabaseSync,
    queryVector: Float32Array,
    candidateDocIds: readonly string[],
    topK: number
  ): VectorSearchResult[];
  searchKnnAsync?(
    db: DatabaseSync,
    queryVector: Float32Array,
    candidateDocIds: readonly string[],
    topK: number,
    signal?: AbortSignal
  ): Promise<VectorSearchResult[]>;
}

export interface LexicalSearchHit {
  chunkRowid: number;
  bm25Score: number;
}

export interface CandidateDocumentFilter {
  projectId: string;
  allowedTiers: readonly AccessClearanceTier[];
  scope?: KnowledgeScope;
  lineageId?: string;
  asOfDate?: string;
}

export interface ReadSectionOptions {
  projectId?: string;
  allowedTiers?: readonly AccessClearanceTier[];
}

export interface KnowledgeSectionContent {
  docId: string;
  lineageId: string;
  title: string;
  version: string;
  status: TemporalDocStatus;
  effectiveFrom: string;
  effectiveUntil?: string;
  sectionId: string;
  sectionPath: string;
  heading: string;
  startLine: number;
  endLine: number;
  content: string;
}

export interface HydratedChunkRow {
  chunkRowid: number;
  chunkId: string;
  rawContent: string;
  contextualText: string;
  tokenCount: number;
  citation: KnowledgeCitation;
}

export interface ListCollectionsFilter {
  scope?: KnowledgeScope;
  projectId?: string;
}

export interface ListDocumentsOptions {
  status?: TemporalDocStatus;
  allowedTiers?: readonly AccessClearanceTier[];
}

export interface CreateCollectionInput {
  collectionId: string;
  name: string;
  scope: KnowledgeScope;
  projectId?: string;
  defaultTier: AccessClearanceTier;
  embeddingModel: string;
  embeddingDim: number;
  createdAt?: number;
}

export interface InsertDocumentTransactionParams {
  doc: KnowledgeDocumentMeta;
  sections: readonly ParsedSection[];
  chunks: readonly StructuredChunk[];
  vectors: readonly Float32Array[];
}

export interface InsertDocumentTransactionResult {
  doc: KnowledgeDocumentMeta;
  supersededDocId?: string;
  chunkCount: number;
  sectionCount: number;
}

export interface CatalogDocumentSummary {
  docId: string;
  lineageId: string;
  title: string;
  version: string;
  effectiveFrom: string;
  accessTier: AccessClearanceTier;
  topHeadings: string[];
}

export interface CatalogCollectionSummary {
  collection: KnowledgeCollection;
  activeDocuments: CatalogDocumentSummary[];
}

export interface SqliteKnowledgeStoreOptions {
  /** SQLite file path or ':memory:' (default: ':memory:'). */
  dbPath?: string;
  /** Storage quantization mode for default blob vector index (default: 'int8'). */
  vectorQuantization?: VectorQuantizationMode;
  /** Optional custom vector backend (e.g., future sqlite-vec extension adapter). */
  vectorBackend?: VectorIndexBackend;
  /** Strict byte-bounded LRU cap for default vector cache (default: 64 MiB). */
  maxVectorCacheBytes?: number;
  /** Vector count threshold for offloading async KNN scans to worker_threads (default: 2,048). */
  knnWorkerThresholdVectors?: number;
  /** Max pooled worker threads for large-scope KNN scans. */
  knnMaxWorkers?: number;
  /** SQLite WAL busy timeout in ms (default: 5000). */
  busyTimeoutMs?: number;
}

export interface ExtractedQueryTerms {
  primaryTerms: string[];
  cjkTrigrams: string[];
  shortTerms: string[];
}

export function asString(value: unknown, field: string): string {
  if (typeof value === 'string') {
    return value;
  }
  throw new TypeError(`Expected string for SQLite column "${field}", got ${typeof value}`);
}

export function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function asNumber(value: unknown, field: string): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  throw new TypeError(`Expected number for SQLite column "${field}", got ${typeof value}`);
}

export function asUint8Array(value: unknown, field: string): Uint8Array {
  if (value instanceof Uint8Array) {
    return value;
  }
  throw new TypeError(`Expected Uint8Array BLOB for SQLite column "${field}"`);
}

export function mapCollectionRow(row: Record<string, unknown>): KnowledgeCollection {
  const projectId = asOptionalString(row['project_id']);
  const base: KnowledgeCollection = {
    collectionId: asString(row['collection_id'], 'collection_id'),
    name: asString(row['name'], 'name'),
    scope: asString(row['scope'], 'scope') as KnowledgeScope,
    defaultTier: asString(row['default_tier'], 'default_tier') as AccessClearanceTier,
    embeddingModel: asString(row['embedding_model'], 'embedding_model'),
    embeddingDim: asNumber(row['embedding_dim'], 'embedding_dim'),
    createdAt: asNumber(row['created_at'], 'created_at')
  };
  if (projectId !== undefined) {
    base.projectId = projectId;
  }
  return base;
}

export function mapDocumentRow(row: Record<string, unknown>): KnowledgeDocumentMeta {
  const effectiveUntil = asOptionalString(row['effective_until']);
  const supersedesDocId = asOptionalString(row['supersedes_doc_id']);
  const changeSummary = asOptionalString(row['change_summary']);

  const doc: KnowledgeDocumentMeta = {
    docId: asString(row['doc_id'], 'doc_id'),
    collectionId: asString(row['collection_id'], 'collection_id'),
    lineageId: asString(row['lineage_id'], 'lineage_id'),
    title: asString(row['title'], 'title'),
    version: asString(row['version'], 'version'),
    status: asString(row['status'], 'status') as TemporalDocStatus,
    effectiveFrom: asString(row['effective_from'], 'effective_from'),
    accessTier: asString(row['access_tier'], 'access_tier') as AccessClearanceTier,
    sourceUri: asString(row['source_uri'], 'source_uri'),
    fileSha256: asString(row['file_sha256'], 'file_sha256'),
    indexedAt: asNumber(row['indexed_at'], 'indexed_at')
  };
  if (effectiveUntil !== undefined) {
    doc.effectiveUntil = effectiveUntil;
  }
  if (supersedesDocId !== undefined) {
    doc.supersedesDocId = supersedesDocId;
  }
  if (changeSummary !== undefined) {
    doc.changeSummary = changeSummary;
  }
  return doc;
}

export function makePlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}
