import type { DatabaseSync } from 'node:sqlite';
import { l2Normalize, quantizeInt8 } from '../embedding.js';
import { KnnWorkerPool, scanQuantizedSlicesInThread } from '../knn-worker-pool.js';
import {
  asOptionalString,
  chunkArray,
  DEFAULT_KNN_WORKER_THRESHOLD_VECTORS,
  DEFAULT_MAX_VECTOR_CACHE_BYTES,
  DOC_ID_BATCH_SIZE,
  makePlaceholders,
  type InProcessBlobVectorIndexOptions,
  type VectorIndexBackend,
  type VectorIndexCacheStats,
  type VectorQuantizationMode,
  type VectorSearchResult,
  type VectorUpsertEntry
} from './types.js';
import {
  loadMissingDocBuckets,
  MAX_CACHED_SCOPE_DESCRIPTORS,
  removeScopesContainingDocs,
  touchCachedDoc,
  type CachedDocBucket,
  type CachedDocQuantizedSlice,
  type DbVectorCacheState
} from './vector-cache.js';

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
    removeScopesContainingDocs(state, invalidated);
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
      transientLoaded = loadMissingDocBuckets(db, state, this.maxCacheBytes, missing);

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
      const bucket = touchCachedDoc(state, docId) ?? transientLoaded?.get(docId);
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
