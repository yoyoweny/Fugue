import * as fs from 'node:fs';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AccessClearanceTier,
  KnowledgeCollection,
  KnowledgeDocumentMeta
} from '@fugue/protocol';
import type { ParsedSection } from '../chunker.js';
import {
  countChunksByDocIdRecord,
  countSectionsByDocIdRecord,
  getHydratedChunkRecords,
  getSectionRecord,
  listDocumentSectionRecords
} from './chunks-repo.js';
import {
  createCollectionRecord,
  deleteCollectionRecord,
  getCollectionRecord,
  listCatalogCollectionRecords,
  listCollectionRecords,
  upsertCollectionRecord
} from './collections-repo.js';
import {
  deleteDocumentRecord,
  getActiveDocumentsByLineageRecords,
  getDocumentRecord,
  getLineageDocumentRecords,
  insertDocumentWithContentRecord,
  listDocumentRecords
} from './documents-repo.js';
import { initializeKnowledgeSchema } from './schema.js';
import { resolveCandidateDocIdRecords, searchLexicalRecords } from './search-queries.js';
import type {
  CandidateDocumentFilter,
  CatalogCollectionSummary,
  CreateCollectionInput,
  HydratedChunkRow,
  InsertDocumentTransactionParams,
  InsertDocumentTransactionResult,
  KnowledgeSectionContent,
  LexicalSearchHit,
  ListCollectionsFilter,
  ListDocumentsOptions,
  ReadSectionOptions,
  SqliteKnowledgeStoreOptions,
  VectorIndexBackend,
  VectorSearchResult
} from './types.js';
import { InProcessBlobVectorIndex } from './vector-index.js';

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

    initializeKnowledgeSchema(this.db);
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

  createCollection(input: CreateCollectionInput): KnowledgeCollection {
    return createCollectionRecord(this.db, input);
  }

  upsertCollection(input: CreateCollectionInput): KnowledgeCollection {
    return upsertCollectionRecord(this.db, input);
  }

  getCollection(collectionId: string): KnowledgeCollection | undefined {
    return getCollectionRecord(this.db, collectionId);
  }

  listCollections(filter?: ListCollectionsFilter): KnowledgeCollection[] {
    return listCollectionRecords(this.db, filter);
  }

  listDocuments(collectionId: string, options?: ListDocumentsOptions): KnowledgeDocumentMeta[] {
    return listDocumentRecords(this.db, collectionId, options);
  }

  deleteCollection(collectionId: string): boolean {
    return this.transaction(() => deleteCollectionRecord(this.db, this.vectorBackend, collectionId));
  }

  getDocument(docId: string): KnowledgeDocumentMeta | undefined {
    return getDocumentRecord(this.db, docId);
  }

  getActiveDocumentsByLineage(collectionId: string, lineageId: string): KnowledgeDocumentMeta[] {
    return getActiveDocumentsByLineageRecords(this.db, collectionId, lineageId);
  }

  countChunksByDocId(docId: string): number {
    return countChunksByDocIdRecord(this.db, docId);
  }

  countSectionsByDocId(docId: string): number {
    return countSectionsByDocIdRecord(this.db, docId);
  }

  deleteDocument(docId: string): boolean {
    return this.transaction(() => deleteDocumentRecord(this.db, this.vectorBackend, docId));
  }

  insertDocumentWithContent(
    params: InsertDocumentTransactionParams
  ): InsertDocumentTransactionResult {
    if (params.chunks.length !== params.vectors.length) {
      throw new RangeError(
        `Chunk count (${params.chunks.length}) does not match vector count (${params.vectors.length}).`
      );
    }
    return this.transaction(() =>
      insertDocumentWithContentRecord(this.db, this.vectorBackend, params)
    );
  }

  resolveCandidateDocIds(filter: CandidateDocumentFilter): string[] {
    return resolveCandidateDocIdRecords(this.db, filter);
  }

  searchLexical(
    query: string,
    candidateDocIds: readonly string[],
    topK: number
  ): LexicalSearchHit[] {
    return searchLexicalRecords(this.db, query, candidateDocIds, topK);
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
    return getHydratedChunkRecords(this.db, chunkRowids);
  }

  getLineageDocuments(
    lineageId: string,
    allowedTiers: readonly AccessClearanceTier[],
    projectId?: string
  ): KnowledgeDocumentMeta[] {
    return getLineageDocumentRecords(this.db, lineageId, allowedTiers, projectId);
  }

  getSection(
    docId: string,
    sectionId: string,
    options?: ReadSectionOptions
  ): KnowledgeSectionContent | undefined {
    return getSectionRecord(this.db, docId, sectionId, options);
  }

  listDocumentSections(docId: string): ParsedSection[] {
    return listDocumentSectionRecords(this.db, docId);
  }

  listCatalogCollections(
    projectId: string,
    allowedTiers: readonly AccessClearanceTier[]
  ): CatalogCollectionSummary[] {
    return listCatalogCollectionRecords(this.db, projectId, allowedTiers);
  }
}
