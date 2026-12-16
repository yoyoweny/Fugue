import * as fs from 'node:fs';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AccessClearanceTier,
  KnowledgeCitation,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  KnowledgeScope,
  TemporalDocStatus
} from '@fugue/protocol';
import type { ParsedSection, StructuredChunk } from './chunker.js';
import { l2Normalize, quantizeInt8 } from './embedding.js';
import {
  KnnWorkerPool,
  scanQuantizedSlicesInThread,
  type QuantizedSliceTransfer
} from './knn-worker-pool.js';

type SqlBindValue = string | number | bigint | null;

export type VectorQuantizationMode = 'int8' | 'float32';

export const DEFAULT_MAX_VECTOR_CACHE_BYTES = 64 * 1024 * 1024; // 64 MiB strict LRU budget
export const DEFAULT_KNN_WORKER_THRESHOLD_VECTORS = 2_048;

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

const DOC_ID_BATCH_SIZE = 500;
const MAX_FTS_TERMS = 24;

function asString(value: unknown, field: string): string {
  if (typeof value === 'string') {
    return value;
  }
  throw new TypeError(`Expected string for SQLite column "${field}", got ${typeof value}`);
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown, field: string): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  throw new TypeError(`Expected number for SQLite column "${field}", got ${typeof value}`);
}

function asUint8Array(value: unknown, field: string): Uint8Array {
  if (value instanceof Uint8Array) {
    return value;
  }
  throw new TypeError(`Expected Uint8Array BLOB for SQLite column "${field}"`);
}

function mapCollectionRow(row: Record<string, unknown>): KnowledgeCollection {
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

function mapDocumentRow(row: Record<string, unknown>): KnowledgeDocumentMeta {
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

function makePlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

/**
 * Escapes a literal term for SQLite FTS5 MATCH by wrapping in double quotes
 * and doubling internal quotes so hyphens (`-`), colons, and boolean keywords
 * (e.g., `SEC-2026-04`, `NOT`, `AND`) are never parsed as FTS5 operators.
 */
export function escapeFts5Phrase(term: string): string {
  const sanitized = term.replace(/[\u0000-\u001f\u007f]/g, '').replace(/"/g, '""');
  return `"${sanitized}"`;
}

const CJK_STOP_SPLIT_REGEX =
  /(?:请问|根据|按照|关于|怎么|如何|什么|哪些|是否|是不是|可以|需要|应该|的|了|吗|呢|和|与|或|在|对|于|把|被)+/g;

export interface ExtractedQueryTerms {
  primaryTerms: string[];
  cjkTrigrams: string[];
  shortTerms: string[];
}

export function extractFts5QueryTerms(rawQuery: string): ExtractedQueryTerms {
  const cleaned = rawQuery.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (cleaned.length === 0) {
    return { primaryTerms: [], cjkTrigrams: [], shortTerms: [] };
  }

  const primarySet = new Set<string>();
  const trigramSet = new Set<string>();
  const shortSet = new Set<string>();

  // 1. Preserve ASCII/alphanumeric compound tokens intact (e.g., SEC-2026-04, ISO-27701, v3.1)
  const codeTokens = cleaned.match(/[A-Za-z0-9]+(?:[-_./:][A-Za-z0-9]+)*/g) ?? [];
  for (const tok of codeTokens) {
    if (tok.length >= 3) {
      primarySet.add(tok);
    } else if (tok.length >= 1) {
      shortSet.add(tok);
    }
  }

  // 2. Extract CJK runs and split long conversational clauses into meaningful terms + trigrams
  const cjkRuns = cleaned.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length >= 3 && run.length <= 8) {
      primarySet.add(run);
    }

    const parts = run
      .split(CJK_STOP_SPLIT_REGEX)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);

    for (const part of parts) {
      if (part.length >= 3) {
        primarySet.add(part);
        if (part.length > 3) {
          for (let i = 0; i <= part.length - 3 && trigramSet.size < MAX_FTS_TERMS; i += 1) {
            trigramSet.add(part.slice(i, i + 3));
          }
        }
      } else if (part.length >= 2) {
        shortSet.add(part);
      }
    }

    if (run.length > 3) {
      for (let i = 0; i <= run.length - 3 && trigramSet.size < MAX_FTS_TERMS; i += 1) {
        trigramSet.add(run.slice(i, i + 3));
      }
    } else if (run.length >= 1 && run.length < 3) {
      shortSet.add(run);
    }
  }

  // Remove trigrams already covered verbatim in primarySet
  for (const p of primarySet) {
    trigramSet.delete(p);
  }

  return {
    primaryTerms: [...primarySet].slice(0, MAX_FTS_TERMS),
    cjkTrigrams: [...trigramSet].slice(0, MAX_FTS_TERMS),
    shortTerms: [...shortSet].slice(0, 12)
  };
}

function escapeSqlLikePattern(term: string): string {
  return term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

interface CachedDocQuantizedSlice extends QuantizedSliceTransfer {
  readonly dim: number;
  readonly count: number;
  readonly byteLength: number;
  readonly buffer: SharedArrayBuffer | ArrayBuffer;
}

interface CachedDocBucket {
  readonly byDim: Map<number, CachedDocQuantizedSlice>;
  readonly byteLength: number;
}

interface CachedScopeDescriptor {
  readonly dim: number;
  readonly docIds: Set<string>;
  readonly orderedDocIds: readonly string[];
}

interface DbVectorCacheState {
  /** Map preserving insertion order as LRU -> MRU for strict byte-bounded eviction. */
  docBuckets: Map<string, CachedDocBucket>;
  /** Lightweight zero-copy scope descriptors (no duplicated vector arrays). */
  scopeDescriptors: Map<string, CachedScopeDescriptor>;
  cachedBytes: number;
  cacheHits: number;
  cacheMisses: number;
  evictions: number;
  workerScans: number;
}

const MAX_CACHED_SCOPE_DESCRIPTORS = 64;

function allocateSharedOrArrayBuffer(byteLength: number): SharedArrayBuffer | ArrayBuffer {
  if (typeof SharedArrayBuffer !== 'undefined') {
    return new SharedArrayBuffer(byteLength);
  }
  return new ArrayBuffer(byteLength);
}

function decodeBlobToQuantizedRow(
  quantType: string,
  blob: Uint8Array,
  dim: number,
  targetVectors: Int8Array,
  targetVectorOffset: number
): number | null {
  if (dim <= 0) {
    return null;
  }
  if (quantType === 'int8') {
    if (blob.byteLength !== dim) {
      return null;
    }
    const int8 = new Int8Array(blob.buffer, blob.byteOffset, dim);
    let normSq = 0;
    for (let i = 0; i < dim; i += 1) {
      const v = int8[i] ?? 0;
      targetVectors[targetVectorOffset + i] = v;
      normSq += v * v;
    }
    if (normSq <= 0) {
      return null;
    }
    return 1 / Math.sqrt(normSq);
  }

  if (blob.byteLength !== dim * 4) {
    return null;
  }
  const aligned = blob.byteOffset % 4 === 0 ? blob : blob.slice();
  const f32 = new Float32Array(aligned.buffer, aligned.byteOffset, dim);
  const { data } = quantizeInt8(f32);
  let normSq = 0;
  for (let i = 0; i < dim; i += 1) {
    const v = data[i] ?? 0;
    targetVectors[targetVectorOffset + i] = v;
    normSq += v * v;
  }
  if (normSq <= 0 || !Number.isFinite(normSq)) {
    return null;
  }
  return 1 / Math.sqrt(normSq);
}

/**
 * Default zero-dependency vector index storing Int8-quantized or Float32 unit vectors
 * inside SQLite `kb_chunks_vec` BLOBs, backed by a single-copy `Int8Array` + `Float32Array`
 * inverse-norm scale cache under a strict 64 MiB byte-bounded LRU budget, with large-scope
 * (`>= 2,048` vectors) async scans offloaded to a pooled `node:worker_threads` executor.
 */
export class InProcessBlobVectorIndex implements VectorIndexBackend {
  readonly quantization: VectorQuantizationMode;
  readonly maxCacheBytes: number;
  readonly workerThresholdVectors: number;
  private readonly maxWorkers?: number;
  private readonly cachesByDb = new WeakMap<DatabaseSync, DbVectorCacheState>();
  private workerPool?: KnnWorkerPool;

  constructor(
    quantization: VectorQuantizationMode = 'int8',
    options: InProcessBlobVectorIndexOptions = {}
  ) {
    this.quantization = quantization;
    this.maxCacheBytes = Math.max(
      0,
      Math.floor(options.maxCacheBytes ?? DEFAULT_MAX_VECTOR_CACHE_BYTES)
    );
    this.workerThresholdVectors = Math.max(
      1,
      Math.floor(options.workerThresholdVectors ?? DEFAULT_KNN_WORKER_THRESHOLD_VECTORS)
    );
    this.maxWorkers = options.maxWorkers;
  }

  private getOrCreateWorkerPool(): KnnWorkerPool {
    if (!this.workerPool) {
      this.workerPool = new KnnWorkerPool(this.maxWorkers);
    }
    return this.workerPool;
  }

  close(): void {
    if (this.workerPool) {
      const pool = this.workerPool;
      this.workerPool = undefined;
      void pool.close();
    }
  }

  private getOrCreateCache(db: DatabaseSync): DbVectorCacheState {
    let state = this.cachesByDb.get(db);
    if (!state) {
      state = {
        docBuckets: new Map(),
        scopeDescriptors: new Map(),
        cachedBytes: 0,
        cacheHits: 0,
        cacheMisses: 0,
        evictions: 0,
        workerScans: 0
      };
      this.cachesByDb.set(db, state);
    }
    return state;
  }

  getCacheStats(db: DatabaseSync): VectorIndexCacheStats {
    const state = this.cachesByDb.get(db);
    if (!state) {
      return {
        cachedDocs: 0,
        cachedScopes: 0,
        cacheHits: 0,
        cacheMisses: 0,
        cachedBytes: 0,
        maxCacheBytes: this.maxCacheBytes,
        evictions: 0,
        workerScans: 0
      };
    }
    return {
      cachedDocs: state.docBuckets.size,
      cachedScopes: state.scopeDescriptors.size,
      cacheHits: state.cacheHits,
      cacheMisses: state.cacheMisses,
      cachedBytes: state.cachedBytes,
      maxCacheBytes: this.maxCacheBytes,
      evictions: state.evictions,
      workerScans: state.workerScans
    };
  }

  invalidateAll(db: DatabaseSync): void {
    const state = this.cachesByDb.get(db);
    if (!state) {
      return;
    }
    state.docBuckets.clear();
    state.scopeDescriptors.clear();
    state.cachedBytes = 0;
  }

  private removeScopesContainingDocs(state: DbVectorCacheState, docIds: ReadonlySet<string>): void {
    if (docIds.size === 0 || state.scopeDescriptors.size === 0) {
      return;
    }
    for (const [scopeKey, desc] of state.scopeDescriptors.entries()) {
      for (const docId of docIds) {
        if (desc.docIds.has(docId)) {
          state.scopeDescriptors.delete(scopeKey);
          break;
        }
      }
    }
  }

  private invalidateDocs(db: DatabaseSync, docIds: Iterable<string>): void {
    const state = this.cachesByDb.get(db);
    if (!state) {
      return;
    }
    const invalidated = new Set<string>();
    for (const docId of docIds) {
      invalidated.add(docId);
      const existing = state.docBuckets.get(docId);
      if (existing) {
        state.cachedBytes = Math.max(0, state.cachedBytes - existing.byteLength);
        state.docBuckets.delete(docId);
      }
    }
    this.removeScopesContainingDocs(state, invalidated);
  }

  private touchCachedDoc(state: DbVectorCacheState, docId: string): CachedDocBucket | undefined {
    const existing = state.docBuckets.get(docId);
    if (!existing) {
      return undefined;
    }
    state.docBuckets.delete(docId);
    state.docBuckets.set(docId, existing);
    return existing;
  }

  private insertCachedDocWithLruEviction(
    state: DbVectorCacheState,
    docId: string,
    bucket: CachedDocBucket
  ): void {
    const prior = state.docBuckets.get(docId);
    if (prior) {
      state.cachedBytes = Math.max(0, state.cachedBytes - prior.byteLength);
      state.docBuckets.delete(docId);
    }

    if (bucket.byteLength > this.maxCacheBytes) {
      // Single document exceeds entire cache budget: do not retain in LRU cache
      this.removeScopesContainingDocs(state, new Set([docId]));
      return;
    }

    const evictedDocs = new Set<string>();
    while (
      state.docBuckets.size > 0 &&
      state.cachedBytes + bucket.byteLength > this.maxCacheBytes
    ) {
      const oldestEntry = state.docBuckets.entries().next();
      if (oldestEntry.done) {
        break;
      }
      const [oldestDocId, oldestBucket] = oldestEntry.value;
      state.docBuckets.delete(oldestDocId);
      state.cachedBytes = Math.max(0, state.cachedBytes - oldestBucket.byteLength);
      state.evictions += 1;
      evictedDocs.add(oldestDocId);
    }

    if (evictedDocs.size > 0) {
      this.removeScopesContainingDocs(state, evictedDocs);
    }

    state.docBuckets.set(docId, bucket);
    state.cachedBytes += bucket.byteLength;
  }

  upsertVectors(db: DatabaseSync, entries: readonly VectorUpsertEntry[]): void {
    if (entries.length === 0) {
      return;
    }

    const stmt = db.prepare(`
      INSERT INTO kb_chunks_vec (chunk_rowid, quant_type, dim, scale, embedding)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(chunk_rowid) DO UPDATE SET
        quant_type = excluded.quant_type,
        dim = excluded.dim,
        scale = excluded.scale,
        embedding = excluded.embedding
    `);

    for (const entry of entries) {
      const normalized = l2Normalize(entry.vector);
      const dim = normalized.length;
      if (this.quantization === 'int8') {
        const { data, scale } = quantizeInt8(normalized);
        const bytes = new Uint8Array(data.byteLength);
        bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        stmt.run(entry.chunkRowid, 'int8', dim, scale, bytes);
      } else {
        const bytes = new Uint8Array(normalized.byteLength);
        bytes.set(new Uint8Array(normalized.buffer, normalized.byteOffset, normalized.byteLength));
        stmt.run(entry.chunkRowid, 'float32', dim, 1.0, bytes);
      }
    }

    // Incrementally invalidate only the documents touched by these upserted chunk rowids
    const state = this.cachesByDb.get(db);
    if (state && (state.docBuckets.size > 0 || state.scopeDescriptors.size > 0)) {
      const affectedDocIds = new Set<string>();
      const rowidBatches = chunkArray(
        entries.map((e) => e.chunkRowid),
        DOC_ID_BATCH_SIZE
      );
      for (const batch of rowidBatches) {
        const placeholders = makePlaceholders(batch.length);
        const rows = db
          .prepare(`SELECT DISTINCT doc_id FROM kb_chunks WHERE chunk_rowid IN (${placeholders})`)
          .all(...batch);
        for (const row of rows) {
          const docId = asOptionalString(row['doc_id']);
          if (docId) {
            affectedDocIds.add(docId);
          }
        }
      }
      if (affectedDocIds.size > 0) {
        this.invalidateDocs(db, affectedDocIds);
      } else {
        this.invalidateAll(db);
      }
    }
  }

  deleteByDocId(db: DatabaseSync, docId: string): void {
    db.prepare(`
      DELETE FROM kb_chunks_vec
      WHERE chunk_rowid IN (SELECT chunk_rowid FROM kb_chunks WHERE doc_id = ?)
    `).run(docId);
    this.invalidateDocs(db, [docId]);
  }

  private loadMissingDocBuckets(
    db: DatabaseSync,
    state: DbVectorCacheState,
    missingDocIds: readonly string[]
  ): Map<string, CachedDocBucket> {
    const loaded = new Map<string, CachedDocBucket>();
    if (missingDocIds.length === 0) {
      return loaded;
    }

    const grouped = new Map<
      string,
      Map<number, Array<{ chunkRowid: number; quantType: string; blob: Uint8Array }>>
    >();
    for (const docId of missingDocIds) {
      grouped.set(docId, new Map());
    }

    for (const batch of chunkArray(missingDocIds, DOC_ID_BATCH_SIZE)) {
      const placeholders = makePlaceholders(batch.length);
      const rows = db
        .prepare(`
          SELECT c.doc_id, v.chunk_rowid, v.quant_type, v.dim, v.embedding
          FROM kb_chunks_vec v
          INNER JOIN kb_chunks c ON c.chunk_rowid = v.chunk_rowid
          WHERE c.doc_id IN (${placeholders})
          ORDER BY c.doc_id ASC, v.chunk_rowid ASC
        `)
        .all(...batch);

      for (const row of rows) {
        const docId = asString(row['doc_id'], 'doc_id');
        const dim = asNumber(row['dim'], 'dim');
        const chunkRowid = asNumber(row['chunk_rowid'], 'chunk_rowid');
        const quantType = asString(row['quant_type'], 'quant_type');
        const blob = asUint8Array(row['embedding'], 'embedding');

        const byDim = grouped.get(docId);
        if (!byDim) continue;
        let list = byDim.get(dim);
        if (!list) {
          list = [];
          byDim.set(dim, list);
        }
        list.push({ chunkRowid, quantType, blob });
      }
    }

    for (const [docId, byDim] of grouped.entries()) {
      const dimSlices = new Map<number, CachedDocQuantizedSlice>();
      let docBytes = 0;

      for (const [dim, rawItems] of byDim.entries()) {
        if (dim <= 0 || rawItems.length === 0) {
          continue;
        }
        const maxCount = rawItems.length;
        const tempRowids = new Float64Array(maxCount);
        const tempScales = new Float32Array(maxCount);
        const tempVectors = new Int8Array(maxCount * dim);
        let validCount = 0;

        for (const item of rawItems) {
          const invNorm = decodeBlobToQuantizedRow(
            item.quantType,
            item.blob,
            dim,
            tempVectors,
            validCount * dim
          );
          if (invNorm !== null) {
            tempRowids[validCount] = item.chunkRowid;
            tempScales[validCount] = invNorm;
            validCount += 1;
          }
        }

        if (validCount > 0) {
          const byteLength = validCount * (12 + dim);
          const sharedBuf = allocateSharedOrArrayBuffer(byteLength);
          new Float64Array(sharedBuf, 0, validCount).set(tempRowids.subarray(0, validCount));
          new Float32Array(sharedBuf, validCount * 8, validCount).set(
            tempScales.subarray(0, validCount)
          );
          new Int8Array(sharedBuf, validCount * 12, validCount * dim).set(
            tempVectors.subarray(0, validCount * dim)
          );

          dimSlices.set(dim, {
            dim,
            count: validCount,
            byteLength,
            buffer: sharedBuf
          });
          docBytes += byteLength;
        }
      }

      const bucket: CachedDocBucket = {
        byDim: dimSlices,
        byteLength: docBytes
      };
      loaded.set(docId, bucket);
      this.insertCachedDocWithLruEviction(state, docId, bucket);
    }

    return loaded;
  }

  private resolveScopeSlices(
    db: DatabaseSync,
    dim: number,
    candidateDocIds: readonly string[]
  ): { slices: CachedDocQuantizedSlice[]; totalVectors: number } {
    const state = this.getOrCreateCache(db);
    const uniqueSorted = [...new Set(candidateDocIds)].sort();
    const scopeKey = `${dim}\u0000${uniqueSorted.join('\u0001')}`;

    const cachedDesc = state.scopeDescriptors.get(scopeKey);
    let allDocsResident = cachedDesc !== undefined;
    if (cachedDesc) {
      for (const docId of cachedDesc.orderedDocIds) {
        if (!state.docBuckets.has(docId)) {
          allDocsResident = false;
          break;
        }
      }
    }

    let transientLoaded: Map<string, CachedDocBucket> | undefined;
    if (cachedDesc && allDocsResident) {
      state.cacheHits += 1;
      state.scopeDescriptors.delete(scopeKey);
      state.scopeDescriptors.set(scopeKey, cachedDesc);
    } else {
      state.cacheMisses += 1;
      const missing: string[] = [];
      for (const docId of uniqueSorted) {
        if (!state.docBuckets.has(docId)) {
          missing.push(docId);
        }
      }
      transientLoaded = this.loadMissingDocBuckets(db, state, missing);

      // Record scope descriptor only if all member documents currently fit inside the LRU cache
      let fitsEntireScope = true;
      for (const docId of uniqueSorted) {
        if (!state.docBuckets.has(docId)) {
          fitsEntireScope = false;
          break;
        }
      }
      if (fitsEntireScope) {
        if (state.scopeDescriptors.size >= MAX_CACHED_SCOPE_DESCRIPTORS) {
          const oldestKey = state.scopeDescriptors.keys().next().value;
          if (oldestKey !== undefined) {
            state.scopeDescriptors.delete(oldestKey);
          }
        }
        state.scopeDescriptors.set(scopeKey, {
          dim,
          docIds: new Set(uniqueSorted),
          orderedDocIds: uniqueSorted
        });
      } else {
        state.scopeDescriptors.delete(scopeKey);
      }
    }

    const slices: CachedDocQuantizedSlice[] = [];
    let totalVectors = 0;
    for (const docId of uniqueSorted) {
      const bucket = this.touchCachedDoc(state, docId) ?? transientLoaded?.get(docId);
      const slice = bucket?.byDim.get(dim);
      if (slice && slice.count > 0) {
        slices.push(slice);
        totalVectors += slice.count;
      }
    }

    return { slices, totalVectors };
  }

  private normalizeNonZeroQuery(queryVector: Float32Array): Float32Array | null {
    if (queryVector.length === 0) {
      return null;
    }
    const qNormVec = l2Normalize(queryVector);
    let qNormSq = 0;
    for (let i = 0; i < qNormVec.length; i += 1) {
      const v = qNormVec[i] ?? 0;
      qNormSq += v * v;
    }
    return qNormSq > 0 ? qNormVec : null;
  }

  searchKnn(
    db: DatabaseSync,
    queryVector: Float32Array,
    candidateDocIds: readonly string[],
    topK: number
  ): VectorSearchResult[] {
    if (candidateDocIds.length === 0 || topK <= 0) {
      return [];
    }
    const qNormVec = this.normalizeNonZeroQuery(queryVector);
    if (!qNormVec) {
      return [];
    }

    const { slices, totalVectors } = this.resolveScopeSlices(db, qNormVec.length, candidateDocIds);
    if (totalVectors === 0) {
      return [];
    }

    return scanQuantizedSlicesInThread(qNormVec.length, qNormVec, slices, topK);
  }

  async searchKnnAsync(
    db: DatabaseSync,
    queryVector: Float32Array,
    candidateDocIds: readonly string[],
    topK: number,
    signal?: AbortSignal
  ): Promise<VectorSearchResult[]> {
    if (signal?.aborted) {
      throw new Error('Knowledge search aborted.');
    }
    if (candidateDocIds.length === 0 || topK <= 0) {
      return [];
    }
    const qNormVec = this.normalizeNonZeroQuery(queryVector);
    if (!qNormVec) {
      return [];
    }

    const { slices, totalVectors } = this.resolveScopeSlices(db, qNormVec.length, candidateDocIds);
    if (totalVectors === 0) {
      return [];
    }

    if (totalVectors >= this.workerThresholdVectors) {
      const state = this.getOrCreateCache(db);
      state.workerScans += 1;
      return this.getOrCreateWorkerPool().scan({
        dim: qNormVec.length,
        topK,
        queryVector: qNormVec,
        slices,
        signal
      });
    }

    return scanQuantizedSlicesInThread(qNormVec.length, qNormVec, slices, topK);
  }
}

/**
 * Embedded single-file SQLite WAL dual-index store (Metadata + FTS5 trigram + Vector BLOBs)
 * built directly on Node 22 native `node:sqlite`.
 */
export class SqliteKnowledgeStore {
  readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly vectorBackend: VectorIndexBackend;
  private txDepth = 0;
  private closed = false;

  constructor(options: SqliteKnowledgeStoreOptions = {}) {
    this.dbPath = options.dbPath ?? ':memory:';
    this.vectorBackend =
      options.vectorBackend ??
      new InProcessBlobVectorIndex(options.vectorQuantization ?? 'int8', {
        maxCacheBytes: options.maxVectorCacheBytes,
        workerThresholdVectors: options.knnWorkerThresholdVectors,
        maxWorkers: options.knnMaxWorkers
      });

    if (this.dbPath !== ':memory:' && !this.dbPath.startsWith('file:')) {
      fs.mkdirSync(path.dirname(path.resolve(this.dbPath)), { recursive: true });
    }

    this.db = new DatabaseSync(this.dbPath);

    const busyTimeout = Math.max(0, Math.floor(options.busyTimeoutMs ?? 5000));
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec(`PRAGMA busy_timeout = ${busyTimeout};`);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');

    this.initializeSchema();
  }

  get database(): DatabaseSync {
    return this.db;
  }

  get vectorIndex(): VectorIndexBackend {
    return this.vectorBackend;
  }

  get journalMode(): string {
    const row = this.db.prepare('PRAGMA journal_mode').get();
    return row && typeof row['journal_mode'] === 'string' ? row['journal_mode'] : 'unknown';
  }

  close(): void {
    if (!this.closed) {
      this.vectorBackend.invalidateAll?.(this.db);
      this.vectorBackend.close?.();
      this.db.close();
      this.closed = true;
    }
  }

  transaction<T>(fn: () => T): T {
    const depth = this.txDepth;
    if (depth === 0) {
      this.db.exec('BEGIN IMMEDIATE');
    } else {
      this.db.exec(`SAVEPOINT kb_sp_${depth}`);
    }
    this.txDepth += 1;
    try {
      const result = fn();
      this.txDepth -= 1;
      if (depth === 0) {
        this.db.exec('COMMIT');
      } else {
        this.db.exec(`RELEASE SAVEPOINT kb_sp_${depth}`);
      }
      return result;
    } catch (err) {
      this.txDepth -= 1;
      try {
        if (depth === 0) {
          this.db.exec('ROLLBACK');
        } else {
          this.db.exec(`ROLLBACK TO SAVEPOINT kb_sp_${depth}`);
          this.db.exec(`RELEASE SAVEPOINT kb_sp_${depth}`);
        }
      } catch {
        // Ignore rollback cleanup errors so the original error surfaces
      }
      this.vectorBackend.invalidateAll?.(this.db);
      throw err;
    }
  }

  private initializeSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kb_collections (
        collection_id    TEXT PRIMARY KEY,
        name             TEXT NOT NULL,
        scope            TEXT NOT NULL CHECK (scope IN ('global', 'project')),
        project_id       TEXT,
        default_tier     TEXT NOT NULL CHECK (default_tier IN ('public', 'internal', 'confidential')),
        embedding_model  TEXT NOT NULL,
        embedding_dim    INTEGER NOT NULL,
        created_at       INTEGER NOT NULL,
        CHECK (
          (scope = 'global' AND project_id IS NULL)
          OR (scope = 'project' AND project_id IS NOT NULL)
        )
      );

      CREATE TABLE IF NOT EXISTS kb_documents (
        doc_id             TEXT PRIMARY KEY,
        collection_id      TEXT NOT NULL REFERENCES kb_collections(collection_id) ON DELETE CASCADE,
        lineage_id         TEXT NOT NULL,
        title              TEXT NOT NULL,
        version            TEXT NOT NULL,
        status             TEXT NOT NULL CHECK (status IN ('active', 'superseded', 'archived')),
        effective_from     TEXT NOT NULL,
        effective_until    TEXT,
        supersedes_doc_id  TEXT REFERENCES kb_documents(doc_id) ON DELETE SET NULL,
        change_summary     TEXT,
        access_tier        TEXT NOT NULL CHECK (access_tier IN ('public', 'internal', 'confidential')),
        source_uri         TEXT NOT NULL,
        file_sha256        TEXT NOT NULL,
        indexed_at         INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_kb_docs_temporal
        ON kb_documents(collection_id, status, access_tier, lineage_id);

      CREATE INDEX IF NOT EXISTS idx_kb_docs_lineage_effective
        ON kb_documents(lineage_id, effective_from);

      CREATE TABLE IF NOT EXISTS kb_sections (
        doc_id           TEXT NOT NULL REFERENCES kb_documents(doc_id) ON DELETE CASCADE,
        section_id       TEXT NOT NULL,
        section_path     TEXT NOT NULL,
        heading          TEXT NOT NULL,
        level            INTEGER NOT NULL,
        start_line       INTEGER NOT NULL,
        end_line         INTEGER NOT NULL,
        raw_content      TEXT NOT NULL,
        PRIMARY KEY (doc_id, section_id)
      );

      CREATE TABLE IF NOT EXISTS kb_chunks (
        chunk_rowid      INTEGER PRIMARY KEY AUTOINCREMENT,
        chunk_id         TEXT NOT NULL UNIQUE,
        doc_id           TEXT NOT NULL REFERENCES kb_documents(doc_id) ON DELETE CASCADE,
        section_id       TEXT NOT NULL,
        section_path     TEXT NOT NULL,
        start_line       INTEGER NOT NULL,
        end_line         INTEGER NOT NULL,
        raw_content      TEXT NOT NULL,
        contextual_text  TEXT NOT NULL,
        token_count      INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_kb_chunks_doc_section
        ON kb_chunks(doc_id, section_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS kb_chunks_fts USING fts5(
        contextual_text,
        content='kb_chunks',
        content_rowid='chunk_rowid',
        tokenize='trigram'
      );

      CREATE TRIGGER IF NOT EXISTS kb_chunks_ai AFTER INSERT ON kb_chunks BEGIN
        INSERT INTO kb_chunks_fts(rowid, contextual_text)
        VALUES (new.chunk_rowid, new.contextual_text);
      END;

      CREATE TRIGGER IF NOT EXISTS kb_chunks_ad AFTER DELETE ON kb_chunks BEGIN
        INSERT INTO kb_chunks_fts(kb_chunks_fts, rowid, contextual_text)
        VALUES ('delete', old.chunk_rowid, old.contextual_text);
      END;

      CREATE TRIGGER IF NOT EXISTS kb_chunks_au AFTER UPDATE ON kb_chunks BEGIN
        INSERT INTO kb_chunks_fts(kb_chunks_fts, rowid, contextual_text)
        VALUES ('delete', old.chunk_rowid, old.contextual_text);
        INSERT INTO kb_chunks_fts(rowid, contextual_text)
        VALUES (new.chunk_rowid, new.contextual_text);
      END;

      CREATE TABLE IF NOT EXISTS kb_chunks_vec (
        chunk_rowid      INTEGER PRIMARY KEY REFERENCES kb_chunks(chunk_rowid) ON DELETE CASCADE,
        quant_type       TEXT NOT NULL CHECK (quant_type IN ('int8', 'float32')),
        dim              INTEGER NOT NULL,
        scale            REAL NOT NULL,
        embedding        BLOB NOT NULL
      );
    `);
  }

  createCollection(input: CreateCollectionInput): KnowledgeCollection {
    if (input.scope === 'global' && input.projectId !== undefined) {
      throw new RangeError('Global collections must not specify a projectId.');
    }
    if (input.scope === 'project' && (!input.projectId || input.projectId.trim().length === 0)) {
      throw new RangeError('Project-scoped collections must specify a non-empty projectId.');
    }
    if (!Number.isInteger(input.embeddingDim) || input.embeddingDim <= 0) {
      throw new RangeError(`embeddingDim must be a positive integer, got ${input.embeddingDim}`);
    }

    const createdAt = input.createdAt ?? Date.now();
    this.db
      .prepare(`
        INSERT INTO kb_collections (
          collection_id, name, scope, project_id, default_tier,
          embedding_model, embedding_dim, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.collectionId,
        input.name,
        input.scope,
        input.scope === 'global' ? null : (input.projectId ?? null),
        input.defaultTier,
        input.embeddingModel,
        input.embeddingDim,
        createdAt
      );

    const col: KnowledgeCollection = {
      collectionId: input.collectionId,
      name: input.name,
      scope: input.scope,
      defaultTier: input.defaultTier,
      embeddingModel: input.embeddingModel,
      embeddingDim: input.embeddingDim,
      createdAt
    };
    if (input.scope === 'project' && input.projectId !== undefined) {
      col.projectId = input.projectId;
    }
    return col;
  }

  upsertCollection(input: CreateCollectionInput): KnowledgeCollection {
    const existing = this.getCollection(input.collectionId);
    if (existing) {
      if (existing.embeddingDim !== input.embeddingDim) {
        throw new RangeError(
          `Collection "${input.collectionId}" already exists with embeddingDim=${existing.embeddingDim}, cannot change to ${input.embeddingDim}.`
        );
      }
      return existing;
    }
    return this.createCollection(input);
  }

  getCollection(collectionId: string): KnowledgeCollection | undefined {
    const row = this.db
      .prepare('SELECT * FROM kb_collections WHERE collection_id = ?')
      .get(collectionId);
    return row ? mapCollectionRow(row) : undefined;
  }

  listCollections(filter?: ListCollectionsFilter): KnowledgeCollection[] {
    const clauses: string[] = [];
    const params: SqlBindValue[] = [];

    if (filter?.scope === 'global') {
      clauses.push("scope = 'global'");
    } else if (filter?.scope === 'project') {
      clauses.push("scope = 'project'");
      if (filter.projectId !== undefined) {
        clauses.push('project_id = ?');
        params.push(filter.projectId);
      }
    } else if (filter?.projectId !== undefined) {
      clauses.push("(scope = 'global' OR (scope = 'project' AND project_id = ?))");
      params.push(filter.projectId);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM kb_collections ${whereSql} ORDER BY collection_id ASC`)
      .all(...params);
    return rows.map((row) => mapCollectionRow(row));
  }

  listDocuments(collectionId: string, options?: ListDocumentsOptions): KnowledgeDocumentMeta[] {
    const clauses: string[] = ['collection_id = ?'];
    const params: SqlBindValue[] = [collectionId];

    if (options?.status !== undefined) {
      clauses.push('status = ?');
      params.push(options.status);
    }

    if (options?.allowedTiers !== undefined) {
      const tiers = [...new Set(options.allowedTiers)].sort();
      if (tiers.length === 0) {
        return [];
      }
      clauses.push(`access_tier IN (${makePlaceholders(tiers.length)})`);
      params.push(...tiers);
    }

    const rows = this.db
      .prepare(`
        SELECT * FROM kb_documents
        WHERE ${clauses.join(' AND ')}
        ORDER BY lineage_id ASC, effective_from DESC, doc_id ASC
      `)
      .all(...params);
    return rows.map((row) => mapDocumentRow(row));
  }

  deleteCollection(collectionId: string): boolean {
    return this.transaction(() => {
      // Explicitly delete child chunks & sections first so kb_chunks_ad triggers keep FTS5 synchronized
      const docRows = this.db
        .prepare('SELECT doc_id FROM kb_documents WHERE collection_id = ?')
        .all(collectionId);
      for (const row of docRows) {
        const docId = asString(row['doc_id'], 'doc_id');
        this.vectorBackend.deleteByDocId(this.db, docId);
        this.db.prepare('DELETE FROM kb_chunks WHERE doc_id = ?').run(docId);
        this.db.prepare('DELETE FROM kb_sections WHERE doc_id = ?').run(docId);
      }
      const res = this.db
        .prepare('DELETE FROM kb_collections WHERE collection_id = ?')
        .run(collectionId);
      return Number(res.changes) > 0;
    });
  }

  getDocument(docId: string): KnowledgeDocumentMeta | undefined {
    const row = this.db.prepare('SELECT * FROM kb_documents WHERE doc_id = ?').get(docId);
    return row ? mapDocumentRow(row) : undefined;
  }

  getActiveDocumentsByLineage(collectionId: string, lineageId: string): KnowledgeDocumentMeta[] {
    const rows = this.db
      .prepare(`
        SELECT * FROM kb_documents
        WHERE collection_id = ? AND lineage_id = ? AND status = 'active'
        ORDER BY effective_from DESC, indexed_at DESC
      `)
      .all(collectionId, lineageId);
    return rows.map((row) => mapDocumentRow(row));
  }

  countChunksByDocId(docId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM kb_chunks WHERE doc_id = ?')
      .get(docId);
    return row ? asNumber(row['cnt'], 'cnt') : 0;
  }

  countSectionsByDocId(docId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM kb_sections WHERE doc_id = ?')
      .get(docId);
    return row ? asNumber(row['cnt'], 'cnt') : 0;
  }

  deleteDocument(docId: string): boolean {
    return this.transaction(() => {
      // Explicit chunk deletion ensures kb_chunks_ad trigger cleans kb_chunks_fts cleanly
      this.vectorBackend.deleteByDocId(this.db, docId);
      this.db.prepare('DELETE FROM kb_chunks WHERE doc_id = ?').run(docId);
      this.db.prepare('DELETE FROM kb_sections WHERE doc_id = ?').run(docId);
      const res = this.db.prepare('DELETE FROM kb_documents WHERE doc_id = ?').run(docId);
      return Number(res.changes) > 0;
    });
  }

  /**
   * Atomically transitions any previous active document in the same `(collection_id, lineage_id)`
   * to `superseded` (populating `effective_until`), inserts the new document + sections + chunks,
   * populates FTS5 via triggers, and writes normalized/quantized vectors into `kb_chunks_vec`.
   */
  insertDocumentWithContent(
    params: InsertDocumentTransactionParams
  ): InsertDocumentTransactionResult {
    if (params.chunks.length !== params.vectors.length) {
      throw new RangeError(
        `Chunk count (${params.chunks.length}) does not match vector count (${params.vectors.length}).`
      );
    }

    return this.transaction(() => {
      const incoming = { ...params.doc };
      let supersededDocId: string | undefined;

      // 1. If overwriting an existing docId, clean its old chunks/sections cleanly first
      const existingSameId = this.getDocument(incoming.docId);
      if (existingSameId) {
        this.vectorBackend.deleteByDocId(this.db, incoming.docId);
        this.db.prepare('DELETE FROM kb_chunks WHERE doc_id = ?').run(incoming.docId);
        this.db.prepare('DELETE FROM kb_sections WHERE doc_id = ?').run(incoming.docId);
        this.db.prepare('DELETE FROM kb_documents WHERE doc_id = ?').run(incoming.docId);
      }

      // 2. When ingesting an active version, atomically supersede previous active doc(s) of the lineage
      if (incoming.status === 'active') {
        const activeDocs = this.getActiveDocumentsByLineage(
          incoming.collectionId,
          incoming.lineageId
        );
        const prevActive = activeDocs[0];
        if (prevActive) {
          supersededDocId = prevActive.docId;
          if (incoming.supersedesDocId === undefined) {
            incoming.supersedesDocId = prevActive.docId;
          }
          const updatePrev = this.db.prepare(`
            UPDATE kb_documents
            SET
              status = 'superseded',
              effective_until = CASE
                WHEN effective_until IS NULL OR effective_until > ? THEN ?
                ELSE effective_until
              END
            WHERE doc_id = ?
          `);
          for (const prev of activeDocs) {
            updatePrev.run(incoming.effectiveFrom, incoming.effectiveFrom, prev.docId);
          }
        }
      }

      // 3. Insert document metadata row
      this.db
        .prepare(`
          INSERT INTO kb_documents (
            doc_id, collection_id, lineage_id, title, version, status,
            effective_from, effective_until, supersedes_doc_id, change_summary,
            access_tier, source_uri, file_sha256, indexed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          incoming.docId,
          incoming.collectionId,
          incoming.lineageId,
          incoming.title,
          incoming.version,
          incoming.status,
          incoming.effectiveFrom,
          incoming.effectiveUntil ?? null,
          incoming.supersedesDocId ?? null,
          incoming.changeSummary ?? null,
          incoming.accessTier,
          incoming.sourceUri,
          incoming.fileSha256,
          incoming.indexedAt
        );

      // 4. Insert lossless unchunked sections for kb_read_section & kb_history diffs
      const insertSection = this.db.prepare(`
        INSERT INTO kb_sections (
          doc_id, section_id, section_path, heading, level,
          start_line, end_line, raw_content
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const sec of params.sections) {
        insertSection.run(
          incoming.docId,
          sec.sectionId,
          sec.sectionPath,
          sec.heading,
          sec.level,
          sec.startLine,
          sec.endLine,
          sec.rawContent
        );
      }

      // 5. Insert chunks (kb_chunks_ai trigger automatically indexes into kb_chunks_fts)
      const insertChunk = this.db.prepare(`
        INSERT INTO kb_chunks (
          chunk_id, doc_id, section_id, section_path,
          start_line, end_line, raw_content, contextual_text, token_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const vectorEntries: VectorUpsertEntry[] = [];
      for (let i = 0; i < params.chunks.length; i += 1) {
        const chunk = params.chunks[i];
        const vec = params.vectors[i];
        if (!chunk || !vec) {
          continue;
        }
        const chunkId = `${incoming.docId}#c${chunk.chunkIndex}`;
        const runRes = insertChunk.run(
          chunkId,
          incoming.docId,
          chunk.sectionId,
          chunk.sectionPath,
          chunk.startLine,
          chunk.endLine,
          chunk.rawContent,
          chunk.contextualText,
          chunk.tokenCount
        );
        vectorEntries.push({
          chunkRowid: Number(runRes.lastInsertRowid),
          vector: vec
        });
      }

      // 6. Write vectors into kb_chunks_vec
      this.vectorBackend.upsertVectors(this.db, vectorEntries);

      const result: InsertDocumentTransactionResult = {
        doc: incoming,
        chunkCount: params.chunks.length,
        sectionCount: params.sections.length
      };
      if (supersededDocId !== undefined) {
        result.supersededDocId = supersededDocId;
      }
      return result;
    });
  }

  /**
   * Hard SQL pre-filter enforcing:
   * - Workspace isolation: global OR current projectId
   * - Security clearance ACL: access_tier IN allowedTiers (fail-closed if empty)
   * - Deterministic temporal routing: status='active' by default, or [effective_from, effective_until) for asOfDate
   */
  resolveCandidateDocIds(filter: CandidateDocumentFilter): string[] {
    const tiers = [...new Set(filter.allowedTiers)];
    if (tiers.length === 0) {
      return [];
    }

    const clauses: string[] = [];
    const params: SqlBindValue[] = [];

    if (filter.scope === 'global') {
      clauses.push("c.scope = 'global'");
    } else if (filter.scope === 'project') {
      clauses.push("c.scope = 'project' AND c.project_id = ?");
      params.push(filter.projectId);
    } else {
      clauses.push("(c.scope = 'global' OR (c.scope = 'project' AND c.project_id = ?))");
      params.push(filter.projectId);
    }

    clauses.push(`d.access_tier IN (${makePlaceholders(tiers.length)})`);
    params.push(...tiers);

    if (filter.lineageId !== undefined && filter.lineageId.trim().length > 0) {
      clauses.push('d.lineage_id = ?');
      params.push(filter.lineageId.trim());
    }

    if (filter.asOfDate !== undefined && filter.asOfDate.trim().length > 0) {
      const asOf = filter.asOfDate.trim();
      clauses.push(
        "d.status != 'archived' AND d.effective_from <= ? AND (d.effective_until IS NULL OR d.effective_until > ?)"
      );
      params.push(asOf, asOf);
    } else {
      clauses.push("d.status = 'active'");
    }

    const sql = `
      SELECT d.doc_id
      FROM kb_documents d
      INNER JOIN kb_collections c ON c.collection_id = d.collection_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY d.doc_id ASC
    `;
    const rows = this.db.prepare(sql).all(...params);
    return rows.map((row) => asString(row['doc_id'], 'doc_id'));
  }

  searchLexical(
    query: string,
    candidateDocIds: readonly string[],
    topK: number
  ): LexicalSearchHit[] {
    if (candidateDocIds.length === 0 || topK <= 0) {
      return [];
    }

    const { primaryTerms, cjkTrigrams, shortTerms } = extractFts5QueryTerms(query);
    const seen = new Set<number>();
    const results: LexicalSearchHit[] = [];

    const runFtsQuery = (terms: readonly string[], limit: number): LexicalSearchHit[] => {
      if (terms.length === 0 || limit <= 0) {
        return [];
      }
      const matchExpr = terms.map(escapeFts5Phrase).join(' OR ');
      const collected: LexicalSearchHit[] = [];

      for (const docBatch of chunkArray(candidateDocIds, DOC_ID_BATCH_SIZE)) {
        const placeholders = makePlaceholders(docBatch.length);
        try {
          const rows = this.db
            .prepare(`
              SELECT
                c.chunk_rowid,
                bm25(kb_chunks_fts) AS bm25_score
              FROM kb_chunks_fts
              INNER JOIN kb_chunks c ON c.chunk_rowid = kb_chunks_fts.rowid
              WHERE kb_chunks_fts MATCH ?
                AND c.doc_id IN (${placeholders})
              ORDER BY bm25_score ASC, c.chunk_rowid ASC
              LIMIT ?
            `)
            .all(matchExpr, ...docBatch, limit);

          for (const row of rows) {
            collected.push({
              chunkRowid: asNumber(row['chunk_rowid'], 'chunk_rowid'),
              bm25Score: asNumber(row['bm25_score'], 'bm25_score')
            });
          }
        } catch {
          // Guard against malformed FTS5 expressions so retrieval gracefully degrades
          return [];
        }
      }

      collected.sort((a, b) => {
        if (a.bm25Score !== b.bm25Score) {
          return a.bm25Score - b.bm25Score;
        }
        return a.chunkRowid - b.chunkRowid;
      });
      return collected.slice(0, limit);
    };

    // Stage 1: High-precision intact tokens (codes like SEC-2026-04 & meaningful phrases)
    if (primaryTerms.length > 0) {
      for (const hit of runFtsQuery(primaryTerms, topK)) {
        if (!seen.has(hit.chunkRowid)) {
          seen.add(hit.chunkRowid);
          results.push(hit);
        }
      }
    }

    // Stage 2: CJK trigram expansion when intact phrases didn't fill topK
    if (results.length < topK && cjkTrigrams.length > 0) {
      for (const hit of runFtsQuery(cjkTrigrams, topK)) {
        if (!seen.has(hit.chunkRowid)) {
          seen.add(hit.chunkRowid);
          results.push(hit);
          if (results.length >= topK) {
            break;
          }
        }
      }
    }

    // Stage 3: Short-token (< 3 chars, e.g., 2-char CJK words) LIKE fallback within ACL candidate set
    if (results.length === 0) {
      const fallbackTerms = (shortTerms.length > 0 ? shortTerms : primaryTerms).slice(0, 8);
      if (fallbackTerms.length > 0) {
        const likeHits: Array<{ chunkRowid: number; matchCount: number }> = [];
        const likeClauses = fallbackTerms.map(() => "LOWER(c.contextual_text) LIKE ? ESCAPE '\\'");
        const likePatterns = fallbackTerms.map((t) => `%${escapeSqlLikePattern(t.toLowerCase())}%`);

        for (const docBatch of chunkArray(candidateDocIds, DOC_ID_BATCH_SIZE)) {
          const placeholders = makePlaceholders(docBatch.length);
          const rows = this.db
            .prepare(`
              SELECT c.chunk_rowid, LOWER(c.contextual_text) AS lower_text
              FROM kb_chunks c
              WHERE c.doc_id IN (${placeholders})
                AND (${likeClauses.join(' OR ')})
              LIMIT ?
            `)
            .all(...docBatch, ...likePatterns, topK * 2);

          for (const row of rows) {
            const chunkRowid = asNumber(row['chunk_rowid'], 'chunk_rowid');
            const lowerText = asString(row['lower_text'], 'lower_text');
            let matchCount = 0;
            for (const term of fallbackTerms) {
              if (lowerText.includes(term.toLowerCase())) {
                matchCount += 1;
              }
            }
            likeHits.push({ chunkRowid, matchCount });
          }
        }

        likeHits.sort((a, b) => {
          if (b.matchCount !== a.matchCount) {
            return b.matchCount - a.matchCount;
          }
          return a.chunkRowid - b.chunkRowid;
        });

        for (const hit of likeHits.slice(0, topK)) {
          if (!seen.has(hit.chunkRowid)) {
            seen.add(hit.chunkRowid);
            results.push({ chunkRowid: hit.chunkRowid, bm25Score: -hit.matchCount });
          }
        }
      }
    }

    return results.slice(0, topK);
  }

  searchVector(
    queryVector: Float32Array,
    candidateDocIds: readonly string[],
    topK: number
  ): VectorSearchResult[] {
    return this.vectorBackend.searchKnn(this.db, queryVector, candidateDocIds, topK);
  }

  async searchVectorAsync(
    queryVector: Float32Array,
    candidateDocIds: readonly string[],
    topK: number,
    signal?: AbortSignal
  ): Promise<VectorSearchResult[]> {
    if (this.vectorBackend.searchKnnAsync) {
      return this.vectorBackend.searchKnnAsync(this.db, queryVector, candidateDocIds, topK, signal);
    }
    return this.vectorBackend.searchKnn(this.db, queryVector, candidateDocIds, topK);
  }

  getHydratedChunks(chunkRowids: readonly number[]): Map<number, HydratedChunkRow> {
    const out = new Map<number, HydratedChunkRow>();
    if (chunkRowids.length === 0) {
      return out;
    }

    for (const batch of chunkArray(chunkRowids, DOC_ID_BATCH_SIZE)) {
      const placeholders = makePlaceholders(batch.length);
      const rows = this.db
        .prepare(`
          SELECT
            ch.chunk_rowid,
            ch.chunk_id,
            ch.doc_id,
            ch.section_id,
            ch.section_path,
            ch.start_line,
            ch.end_line,
            ch.raw_content,
            ch.contextual_text,
            ch.token_count,
            d.lineage_id,
            d.title,
            d.version,
            d.status,
            d.effective_from,
            d.effective_until
          FROM kb_chunks ch
          INNER JOIN kb_documents d ON d.doc_id = ch.doc_id
          WHERE ch.chunk_rowid IN (${placeholders})
        `)
        .all(...batch);

      for (const row of rows) {
        const chunkRowid = asNumber(row['chunk_rowid'], 'chunk_rowid');
        const effectiveUntil = asOptionalString(row['effective_until']);
        const citation: KnowledgeCitation = {
          docId: asString(row['doc_id'], 'doc_id'),
          lineageId: asString(row['lineage_id'], 'lineage_id'),
          title: asString(row['title'], 'title'),
          version: asString(row['version'], 'version'),
          status: asString(row['status'], 'status') as TemporalDocStatus,
          effectiveFrom: asString(row['effective_from'], 'effective_from'),
          sectionId: asString(row['section_id'], 'section_id'),
          sectionPath: asString(row['section_path'], 'section_path'),
          startLine: asNumber(row['start_line'], 'start_line'),
          endLine: asNumber(row['end_line'], 'end_line')
        };
        if (effectiveUntil !== undefined) {
          citation.effectiveUntil = effectiveUntil;
        }

        out.set(chunkRowid, {
          chunkRowid,
          chunkId: asString(row['chunk_id'], 'chunk_id'),
          rawContent: asString(row['raw_content'], 'raw_content'),
          contextualText: asString(row['contextual_text'], 'contextual_text'),
          tokenCount: asNumber(row['token_count'], 'token_count'),
          citation
        });
      }
    }

    return out;
  }

  getLineageDocuments(
    lineageId: string,
    allowedTiers: readonly AccessClearanceTier[],
    projectId?: string
  ): KnowledgeDocumentMeta[] {
    const tiers = [...new Set(allowedTiers)];
    if (tiers.length === 0 || lineageId.trim().length === 0) {
      return [];
    }

    const clauses: string[] = [
      'd.lineage_id = ?',
      `d.access_tier IN (${makePlaceholders(tiers.length)})`
    ];
    const params: SqlBindValue[] = [lineageId.trim(), ...tiers];

    if (projectId !== undefined && projectId.trim().length > 0) {
      clauses.push("(c.scope = 'global' OR (c.scope = 'project' AND c.project_id = ?))");
      params.push(projectId.trim());
    }

    const rows = this.db
      .prepare(`
        SELECT d.*
        FROM kb_documents d
        INNER JOIN kb_collections c ON c.collection_id = d.collection_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY d.effective_from ASC, d.indexed_at ASC, d.doc_id ASC
      `)
      .all(...params);

    return rows.map((row) => mapDocumentRow(row));
  }

  getSection(
    docId: string,
    sectionId: string,
    options?: ReadSectionOptions
  ): KnowledgeSectionContent | undefined {
    const clauses: string[] = ['d.doc_id = ?'];
    const params: SqlBindValue[] = [docId];

    if (options?.allowedTiers !== undefined) {
      const tiers = [...new Set(options.allowedTiers)];
      if (tiers.length === 0) {
        return undefined;
      }
      clauses.push(`d.access_tier IN (${makePlaceholders(tiers.length)})`);
      params.push(...tiers);
    }

    if (options?.projectId !== undefined) {
      clauses.push("(c.scope = 'global' OR (c.scope = 'project' AND c.project_id = ?))");
      params.push(options.projectId);
    }

    const docRow = this.db
      .prepare(`
        SELECT d.*
        FROM kb_documents d
        INNER JOIN kb_collections c ON c.collection_id = d.collection_id
        WHERE ${clauses.join(' AND ')}
      `)
      .get(...params);

    if (!docRow) {
      return undefined;
    }

    const doc = mapDocumentRow(docRow);

    // Primary path: lossless unchunked section from kb_sections
    const secRow = this.db
      .prepare(`
        SELECT section_id, section_path, heading, start_line, end_line, raw_content
        FROM kb_sections
        WHERE doc_id = ? AND section_id = ?
      `)
      .get(docId, sectionId);

    if (secRow) {
      const out: KnowledgeSectionContent = {
        docId: doc.docId,
        lineageId: doc.lineageId,
        title: doc.title,
        version: doc.version,
        status: doc.status,
        effectiveFrom: doc.effectiveFrom,
        sectionId: asString(secRow['section_id'], 'section_id'),
        sectionPath: asString(secRow['section_path'], 'section_path'),
        heading: asString(secRow['heading'], 'heading'),
        startLine: asNumber(secRow['start_line'], 'start_line'),
        endLine: asNumber(secRow['end_line'], 'end_line'),
        content: asString(secRow['raw_content'], 'raw_content')
      };
      if (doc.effectiveUntil !== undefined) {
        out.effectiveUntil = doc.effectiveUntil;
      }
      return out;
    }

    // Fallback path: stitch kb_chunks belonging to (docId, sectionId) if kb_sections was omitted
    const chunkRows = this.db
      .prepare(`
        SELECT section_path, start_line, end_line, raw_content
        FROM kb_chunks
        WHERE doc_id = ? AND section_id = ?
        ORDER BY chunk_rowid ASC
      `)
      .all(docId, sectionId);

    const firstChunk = chunkRows[0];
    if (!firstChunk) {
      return undefined;
    }

    let minStart = asNumber(firstChunk['start_line'], 'start_line');
    let maxEnd = asNumber(firstChunk['end_line'], 'end_line');
    const parts: string[] = [];
    for (const row of chunkRows) {
      minStart = Math.min(minStart, asNumber(row['start_line'], 'start_line'));
      maxEnd = Math.max(maxEnd, asNumber(row['end_line'], 'end_line'));
      parts.push(asString(row['raw_content'], 'raw_content'));
    }

    const sectionPath = asString(firstChunk['section_path'], 'section_path');
    const pathSegments = sectionPath.split(' > ');
    const heading = pathSegments[pathSegments.length - 1] ?? sectionPath;

    const out: KnowledgeSectionContent = {
      docId: doc.docId,
      lineageId: doc.lineageId,
      title: doc.title,
      version: doc.version,
      status: doc.status,
      effectiveFrom: doc.effectiveFrom,
      sectionId,
      sectionPath,
      heading,
      startLine: minStart,
      endLine: maxEnd,
      content: parts.join('\n\n')
    };
    if (doc.effectiveUntil !== undefined) {
      out.effectiveUntil = doc.effectiveUntil;
    }
    return out;
  }

  listDocumentSections(docId: string): ParsedSection[] {
    const rows = this.db
      .prepare(`
        SELECT section_id, section_path, heading, level, start_line, end_line, raw_content
        FROM kb_sections
        WHERE doc_id = ?
        ORDER BY start_line ASC, section_id ASC
      `)
      .all(docId);

    return rows.map((row) => ({
      sectionId: asString(row['section_id'], 'section_id'),
      sectionPath: asString(row['section_path'], 'section_path'),
      heading: asString(row['heading'], 'heading'),
      level: asNumber(row['level'], 'level'),
      startLine: asNumber(row['start_line'], 'start_line'),
      endLine: asNumber(row['end_line'], 'end_line'),
      rawContent: asString(row['raw_content'], 'raw_content')
    }));
  }

  listCatalogCollections(
    projectId: string,
    allowedTiers: readonly AccessClearanceTier[]
  ): CatalogCollectionSummary[] {
    const tiers = [...new Set(allowedTiers)].sort();
    if (tiers.length === 0) {
      return [];
    }

    const collections = this.listCollections({ projectId });
    const summaries: CatalogCollectionSummary[] = [];
    const tierPlaceholders = makePlaceholders(tiers.length);

    for (const collection of collections) {
      const docRows = this.db
        .prepare(`
          SELECT doc_id, lineage_id, title, version, effective_from, access_tier
          FROM kb_documents
          WHERE collection_id = ?
            AND status = 'active'
            AND access_tier IN (${tierPlaceholders})
          ORDER BY lineage_id ASC, doc_id ASC
        `)
        .all(collection.collectionId, ...tiers);

      const activeDocuments: CatalogDocumentSummary[] = [];
      for (const row of docRows) {
        const docId = asString(row['doc_id'], 'doc_id');
        const headingRows = this.db
          .prepare(`
            SELECT heading
            FROM kb_sections
            WHERE doc_id = ? AND level > 0 AND level <= 2
            ORDER BY start_line ASC, section_id ASC
            LIMIT 4
          `)
          .all(docId);

        activeDocuments.push({
          docId,
          lineageId: asString(row['lineage_id'], 'lineage_id'),
          title: asString(row['title'], 'title'),
          version: asString(row['version'], 'version'),
          effectiveFrom: asString(row['effective_from'], 'effective_from'),
          accessTier: asString(row['access_tier'], 'access_tier') as AccessClearanceTier,
          topHeadings: headingRows.map((h) => asString(h['heading'], 'heading'))
        });
      }

      if (activeDocuments.length > 0) {
        summaries.push({ collection, activeDocuments });
      }
    }

    return summaries;
  }
}
