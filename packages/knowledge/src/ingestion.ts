import { createHash } from 'node:crypto';
import type {
  AccessClearanceTier,
  KnowledgeDocumentMeta,
  TemporalDocStatus
} from '@fugue/protocol';
import {
  chunkMarkdownDocument,
  type ChunkDocumentContext,
  type ChunkerOptions
} from './chunker.js';
import type { EmbeddingProvider } from './embedding.js';
import type { SqliteKnowledgeStore } from './store.js';

export interface KnowledgeIngestionPipelineOptions {
  store: SqliteKnowledgeStore;
  embedder: EmbeddingProvider;
  chunkerOptions?: ChunkerOptions;
}

export interface IngestDocumentInput {
  collectionId: string;
  lineageId: string;
  title: string;
  version: string;
  content: string;
  /** ISO 8601 date string (e.g., '2026-03-01') when this version takes effect. */
  effectiveFrom: string;
  /** Optional explicit expiry ISO date string (usually omitted for active versions). */
  effectiveUntil?: string;
  /** Document temporal lifecycle status (default: 'active'). */
  status?: TemporalDocStatus;
  /** Document access tier (defaults to collection's defaultTier). */
  accessTier?: AccessClearanceTier;
  sourceUri: string;
  changeSummary?: string;
  /** Optional explicit docId; auto-generated deterministically if omitted. */
  docId?: string;
  /** Optional explicit supersedesDocId; auto-linked to prior active doc when omitted. */
  supersedesDocId?: string;
  /** Optional indexing timestamp in ms (default: Date.now()). */
  indexedAt?: number;
  /** Optional per-document chunker overrides. */
  chunkerOptions?: ChunkerOptions;
  signal?: AbortSignal;
}

export interface IngestDocumentResult {
  status: 'ingested' | 'skipped_unchanged';
  doc: KnowledgeDocumentMeta;
  supersededDocId?: string;
  chunkCount: number;
  sectionCount: number;
}

const ISO_DATE_PREFIX_REGEX = /^\d{4}-\d{2}-\d{2}(?:$|T)/;
const TRAILING_VERSION_SUFFIX_REGEX = /(?:[-_.\s]+v?\d+(?:\.\d+)*)+$/i;

export function computeContentSha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Derives a deterministic, version-agnostic lineage slug from a document title or filename
 * (never timestamp-based) so revising `policy-v1.md` -> `policy-v2.md` shares the same lineage
 * when an explicit `lineageId` is not supplied.
 */
export function deriveStableLineageId(seed: string): string {
  const withoutExt = seed.trim().replace(/\.[A-Za-z0-9]{1,8}$/, '');
  const stem = withoutExt.replace(TRAILING_VERSION_SUFFIX_REGEX, '').trim() || withoutExt.trim() || 'doc';
  const normalized = stem.toLowerCase();
  const slug = normalized
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  const hash = createHash('sha256').update(normalized).digest('hex').slice(0, 8);
  return `doc_${slug || 'item'}_${hash}`;
}

/**
 * Suggests the next sequential version tag when revising an existing lineage document
 * (e.g. `v1` -> `v2`, `v1.0` -> `v2.0`, `1.2` -> `1.3`).
 */
export function suggestNextDocumentVersion(previousVersion?: string): string {
  const trimmed = (previousVersion ?? '').trim();
  if (trimmed.length === 0) {
    return 'v1';
  }
  const majorDotZero = /^([vV]?)(\d+)\.0$/.exec(trimmed);
  if (majorDotZero) {
    return `${majorDotZero[1] ?? 'v'}${Number(majorDotZero[2]) + 1}.0`;
  }
  const trailingInt = /^(.*?)(\d+)$/.exec(trimmed);
  if (trailingInt) {
    return `${trailingInt[1] ?? ''}${Number(trailingInt[2]) + 1}`;
  }
  return `${trimmed}-rev2`;
}

function generateDocId(
  collectionId: string,
  lineageId: string,
  version: string,
  fileSha256: string
): string {
  const safeLineage = lineageId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32);
  const safeVersion = version.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 24);
  const shortHash = createHash('sha256')
    .update(`${collectionId}:${lineageId}:${version}:${fileSha256}`)
    .digest('hex')
    .slice(0, 10);
  return `doc_${safeLineage}_${safeVersion}_${shortHash}`;
}

/**
 * Asynchronous background ingestion pipeline handling:
 * 1. SHA-256 incremental fingerprint deduplication (skipping unchanged documents with zero embedding cost)
 * 2. AST structural Markdown chunking + table/code protection + contextual header prepending
 * 3. Batched async embedding outside SQLite write locks
 * 4. Single-transaction temporal lineage transition (`active` -> `superseded` + `effective_until`)
 *    and atomic dual-index writes (Metadata + FTS5 + Vector BLOBs).
 */
export class KnowledgeIngestionPipeline {
  private readonly store: SqliteKnowledgeStore;
  private embedder: EmbeddingProvider;
  private readonly defaultChunkerOptions: ChunkerOptions;

  constructor(options: KnowledgeIngestionPipelineOptions) {
    this.store = options.store;
    this.embedder = options.embedder;
    this.defaultChunkerOptions = { ...(options.chunkerOptions ?? {}) };
  }

  getEmbedder(): EmbeddingProvider {
    return this.embedder;
  }

  setEmbedder(embedder: EmbeddingProvider): void {
    this.embedder = embedder;
  }

  async ingestDocument(input: IngestDocumentInput): Promise<IngestDocumentResult> {
    if (input.signal?.aborted) {
      throw new Error('Knowledge ingestion aborted.');
    }

    const collection = this.store.getCollection(input.collectionId);
    if (!collection) {
      throw new Error(`Knowledge collection "${input.collectionId}" does not exist.`);
    }
    if (collection.embeddingDim !== this.embedder.dimensions) {
      throw new RangeError(
        `Embedding dimension mismatch for collection "${input.collectionId}": collection expects ${collection.embeddingDim}, provider "${this.embedder.modelId}" produces ${this.embedder.dimensions}.`
      );
    }

    const lineageId = input.lineageId.trim();
    const version = input.version.trim();
    const effectiveFrom = input.effectiveFrom.trim();
    if (lineageId.length === 0) {
      throw new RangeError('lineageId must be a non-empty string.');
    }
    if (version.length === 0) {
      throw new RangeError('version must be a non-empty string.');
    }
    if (!ISO_DATE_PREFIX_REGEX.test(effectiveFrom)) {
      throw new RangeError(
        `effectiveFrom must start with an ISO date (YYYY-MM-DD), got "${input.effectiveFrom}".`
      );
    }
    if (input.effectiveUntil !== undefined && !ISO_DATE_PREFIX_REGEX.test(input.effectiveUntil.trim())) {
      throw new RangeError(
        `effectiveUntil must start with an ISO date (YYYY-MM-DD), got "${input.effectiveUntil}".`
      );
    }

    const targetStatus: TemporalDocStatus = input.status ?? 'active';
    const accessTier: AccessClearanceTier = input.accessTier ?? collection.defaultTier;
    const fileSha256 = computeContentSha256(input.content);

    // 1. SHA-256 incremental skip check (zero embedding API calls when unchanged)
    if (input.docId !== undefined) {
      const existingById = this.store.getDocument(input.docId);
      if (
        existingById &&
        existingById.collectionId === input.collectionId &&
        existingById.lineageId === lineageId &&
        existingById.version === version &&
        existingById.status === targetStatus &&
        existingById.accessTier === accessTier &&
        existingById.title === input.title &&
        existingById.effectiveFrom === effectiveFrom &&
        existingById.fileSha256 === fileSha256
      ) {
        return {
          status: 'skipped_unchanged',
          doc: existingById,
          chunkCount: this.store.countChunksByDocId(existingById.docId),
          sectionCount: this.store.countSectionsByDocId(existingById.docId)
        };
      }
    }

    if (targetStatus === 'active') {
      const currentActive = this.store.getActiveDocumentsByLineage(input.collectionId, lineageId);
      const requestedEffectiveUntil = input.effectiveUntil?.trim();
      const matchingActive = currentActive.find(
        (doc) =>
          doc.fileSha256 === fileSha256 &&
          doc.accessTier === accessTier &&
          (requestedEffectiveUntil === undefined || doc.effectiveUntil === requestedEffectiveUntil)
      );
      if (matchingActive) {
        return {
          status: 'skipped_unchanged',
          doc: matchingActive,
          chunkCount: this.store.countChunksByDocId(matchingActive.docId),
          sectionCount: this.store.countSectionsByDocId(matchingActive.docId)
        };
      }
    }

    // 2. AST structural chunking + contextual header prepending
    const chunkCtx: ChunkDocumentContext = {
      title: input.title,
      version,
      status: targetStatus,
      effectiveFrom
    };
    if (input.effectiveUntil !== undefined) {
      chunkCtx.effectiveUntil = input.effectiveUntil.trim();
    }

    const chunkerOpts: ChunkerOptions = {
      ...this.defaultChunkerOptions,
      ...(input.chunkerOptions ?? {})
    };
    const { sections, chunks } = chunkMarkdownDocument(input.content, chunkCtx, chunkerOpts);

    // 3. Async batched vectorization OUTSIDE the SQLite transaction (zero DB lock contention)
    const contextualTexts = chunks.map((c) => c.contextualText);
    const vectors =
      contextualTexts.length > 0
        ? await this.embedder.embedTexts(contextualTexts, input.signal)
        : [];

    if (vectors.length !== chunks.length) {
      throw new Error(
        `Embedding provider returned ${vectors.length} vectors for ${chunks.length} chunks.`
      );
    }

    const docId = input.docId ?? generateDocId(input.collectionId, lineageId, version, fileSha256);
    const docMeta: KnowledgeDocumentMeta = {
      docId,
      collectionId: input.collectionId,
      lineageId,
      title: input.title,
      version,
      status: targetStatus,
      effectiveFrom,
      accessTier,
      sourceUri: input.sourceUri,
      fileSha256,
      indexedAt: input.indexedAt ?? Date.now()
    };
    if (input.effectiveUntil !== undefined) {
      docMeta.effectiveUntil = input.effectiveUntil.trim();
    }
    if (input.supersedesDocId !== undefined) {
      docMeta.supersedesDocId = input.supersedesDocId;
    }
    if (input.changeSummary !== undefined) {
      docMeta.changeSummary = input.changeSummary;
    }

    // 4. Atomic single-transaction lineage transition + dual-index persistence
    const txResult = this.store.insertDocumentWithContent({
      doc: docMeta,
      sections,
      chunks,
      vectors
    });

    const result: IngestDocumentResult = {
      status: 'ingested',
      doc: txResult.doc,
      chunkCount: txResult.chunkCount,
      sectionCount: txResult.sectionCount
    };
    if (txResult.supersededDocId !== undefined) {
      result.supersededDocId = txResult.supersededDocId;
    }
    return result;
  }

  /**
   * Sequentially ingests a batch of documents, preserving lineage revision order
   * (e.g., v1.0 -> v2.0 -> v3.0).
   */
  async ingestBatch(
    inputs: readonly IngestDocumentInput[],
    options?: { signal?: AbortSignal }
  ): Promise<IngestDocumentResult[]> {
    const results: IngestDocumentResult[] = [];
    for (const item of inputs) {
      const merged: IngestDocumentInput =
        options?.signal && !item.signal ? { ...item, signal: options.signal } : item;
      results.push(await this.ingestDocument(merged));
    }
    return results;
  }
}
