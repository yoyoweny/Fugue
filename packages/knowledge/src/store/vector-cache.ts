import type { DatabaseSync } from 'node:sqlite';
import { quantizeInt8 } from '../embedding.js';
import type { QuantizedSliceTransfer } from '../knn-worker-pool.js';
import {
  asNumber,
  asString,
  asUint8Array,
  chunkArray,
  DOC_ID_BATCH_SIZE,
  makePlaceholders
} from './types.js';

export interface CachedDocQuantizedSlice extends QuantizedSliceTransfer {
  readonly dim: number;
  readonly count: number;
  readonly byteLength: number;
  readonly buffer: SharedArrayBuffer | ArrayBuffer;
}

export interface CachedDocBucket {
  readonly byDim: Map<number, CachedDocQuantizedSlice>;
  readonly byteLength: number;
}

export interface CachedScopeDescriptor {
  readonly dim: number;
  readonly docIds: Set<string>;
  readonly orderedDocIds: readonly string[];
}

export interface DbVectorCacheState {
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

export const MAX_CACHED_SCOPE_DESCRIPTORS = 64;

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

export function removeScopesContainingDocs(
  state: DbVectorCacheState,
  docIds: ReadonlySet<string>
): void {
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

export function touchCachedDoc(
  state: DbVectorCacheState,
  docId: string
): CachedDocBucket | undefined {
  const existing = state.docBuckets.get(docId);
  if (!existing) {
    return undefined;
  }
  state.docBuckets.delete(docId);
  state.docBuckets.set(docId, existing);
  return existing;
}

export function insertCachedDocWithLruEviction(
  state: DbVectorCacheState,
  maxCacheBytes: number,
  docId: string,
  bucket: CachedDocBucket
): void {
  const prior = state.docBuckets.get(docId);
  if (prior) {
    state.cachedBytes = Math.max(0, state.cachedBytes - prior.byteLength);
    state.docBuckets.delete(docId);
  }

  if (bucket.byteLength > maxCacheBytes) {
    // Single document exceeds entire cache budget: do not retain in LRU cache
    removeScopesContainingDocs(state, new Set([docId]));
    return;
  }

  const evictedDocs = new Set<string>();
  while (
    state.docBuckets.size > 0 &&
    state.cachedBytes + bucket.byteLength > maxCacheBytes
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
    removeScopesContainingDocs(state, evictedDocs);
  }

  state.docBuckets.set(docId, bucket);
  state.cachedBytes += bucket.byteLength;
}

export function loadMissingDocBuckets(
  db: DatabaseSync,
  state: DbVectorCacheState,
  maxCacheBytes: number,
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
    insertCachedDocWithLruEviction(state, maxCacheBytes, docId, bucket);
  }

  return loaded;
}
