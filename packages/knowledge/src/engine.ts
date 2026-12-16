import {
  computeRrfScore,
  type AccessClearanceTier,
  type KnowledgeChunkHit,
  type KnowledgeCollection,
  type KnowledgeDocumentMeta,
  type KnowledgeScope,
  type TemporalDocStatus
} from '@fugue/protocol';
import { estimateTextTokens } from './chunker.js';
import {
  embedSingleQuery,
  type EmbeddingProvider,
  type RerankCandidate,
  type RerankerProvider
} from './embedding.js';
import type {
  KnowledgeSectionContent,
  ListCollectionsFilter,
  ListDocumentsOptions,
  ReadSectionOptions,
  SqliteKnowledgeStore
} from './store.js';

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

const ISO_DATE_PREFIX_REGEX = /^\d{4}-\d{2}-\d{2}(?:$|T)/;
const DEFAULT_CHANNEL_TOP_K = 30;
const DEFAULT_TOP_K = 6;
const DEFAULT_RERANK_POOL_SIZE = 20;
const DEFAULT_RRF_K = 60;
const DEFAULT_QUERY_CACHE_SIZE = 128;
const DEFAULT_CATALOG_MAX_TOKENS = 350;

function summarizeSnippet(text: string, maxChars = 140): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxChars) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxChars - 1)}…`;
}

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
    if (params.signal?.aborted) {
      throw new Error('Knowledge search aborted.');
    }

    const query = params.query.trim();
    if (query.length === 0) {
      return [];
    }

    let asOfDate: string | undefined;
    if (params.asOfDate !== undefined) {
      const trimmedDate = params.asOfDate.trim();
      if (trimmedDate.length > 0) {
        if (!ISO_DATE_PREFIX_REGEX.test(trimmedDate)) {
          throw new RangeError(
            `asOfDate must be an ISO date string (YYYY-MM-DD), got "${params.asOfDate}".`
          );
        }
        asOfDate = trimmedDate;
      }
    }

    const topK = Math.max(1, Math.min(100, Math.floor(params.topK ?? this.defaultTopK)));

    // 1. Hard SQL ACL + Workspace Scope + Temporal pre-filtering
    const candidateDocIds = this.store.resolveCandidateDocIds({
      projectId: params.projectId,
      allowedTiers: params.allowedTiers,
      scope: params.scope,
      lineageId: params.lineageId,
      asOfDate
    });

    if (candidateDocIds.length === 0) {
      return [];
    }

    // 2. Dual-channel parallel recall (FTS5 BM25 + Vector Cosine KNN)
    const channelLimit = Math.max(this.channelTopK, topK * 3);
    const [lexicalHits, vectorHits] = await Promise.all([
      Promise.resolve().then(() => this.store.searchLexical(query, candidateDocIds, channelLimit)),
      this.embedQueryCached(query, params.signal).then((queryVec) =>
        this.store.searchVectorAsync(queryVec, candidateDocIds, channelLimit, params.signal)
      )
    ]);

    const lexicalRanks = new Map<number, number>();
    for (let i = 0; i < lexicalHits.length; i += 1) {
      const hit = lexicalHits[i];
      if (hit) {
        lexicalRanks.set(hit.chunkRowid, i + 1);
      }
    }

    const vectorRanks = new Map<number, number>();
    for (let i = 0; i < vectorHits.length; i += 1) {
      const hit = vectorHits[i];
      if (hit) {
        vectorRanks.set(hit.chunkRowid, i + 1);
      }
    }

    const allRowids = new Set<number>([...lexicalRanks.keys(), ...vectorRanks.keys()]);
    if (allRowids.size === 0) {
      return [];
    }

    // 3. Reciprocal Rank Fusion (RRF)
    const rrfK = params.rrfK ?? this.defaultRrfK;
    const lexicalWeight = params.lexicalWeight ?? this.defaultLexicalWeight;
    const vectorWeight = params.vectorWeight ?? this.defaultVectorWeight;

    interface FusedEntry {
      chunkRowid: number;
      scoreRrf: number;
      lexicalRank?: number;
      vectorRank?: number;
    }

    const fused: FusedEntry[] = [];
    for (const chunkRowid of allRowids) {
      const lexicalRank = lexicalRanks.get(chunkRowid);
      const vectorRank = vectorRanks.get(chunkRowid);
      const scoreRrf = computeRrfScore({
        lexicalRank,
        vectorRank,
        k: rrfK,
        lexicalWeight,
        vectorWeight
      });
      const entry: FusedEntry = { chunkRowid, scoreRrf };
      if (lexicalRank !== undefined) {
        entry.lexicalRank = lexicalRank;
      }
      if (vectorRank !== undefined) {
        entry.vectorRank = vectorRank;
      }
      fused.push(entry);
    }

    fused.sort((a, b) => {
      if (b.scoreRrf !== a.scoreRrf) {
        return b.scoreRrf - a.scoreRrf;
      }
      const bestRankA = Math.min(
        a.lexicalRank ?? Number.POSITIVE_INFINITY,
        a.vectorRank ?? Number.POSITIVE_INFINITY
      );
      const bestRankB = Math.min(
        b.lexicalRank ?? Number.POSITIVE_INFINITY,
        b.vectorRank ?? Number.POSITIVE_INFINITY
      );
      if (bestRankA !== bestRankB) {
        return bestRankA - bestRankB;
      }
      return a.chunkRowid - b.chunkRowid;
    });

    const poolSize = this.reranker ? Math.max(topK, this.rerankPoolSize) : topK;
    const pool = fused.slice(0, poolSize);
    const hydratedMap = this.store.getHydratedChunks(pool.map((p) => p.chunkRowid));

    const assembled: Array<{ hit: KnowledgeChunkHit; contextualText: string }> = [];
    for (const item of pool) {
      const hydrated = hydratedMap.get(item.chunkRowid);
      if (!hydrated) {
        continue;
      }
      const hit: KnowledgeChunkHit = {
        chunkId: hydrated.chunkId,
        scoreRrf: item.scoreRrf,
        content: hydrated.rawContent,
        citation: hydrated.citation
      };
      if (item.lexicalRank !== undefined) {
        hit.lexicalRank = item.lexicalRank;
      }
      if (item.vectorRank !== undefined) {
        hit.vectorRank = item.vectorRank;
      }
      assembled.push({ hit, contextualText: hydrated.contextualText });
    }

    // 4. Optional Cross-Encoder Reranking
    if (this.reranker && assembled.length > 1) {
      const rerankCandidates: RerankCandidate[] = assembled.map((entry) => ({
        chunkId: entry.hit.chunkId,
        content: entry.hit.content,
        contextualText: entry.contextualText,
        initialScore: entry.hit.scoreRrf
      }));
      const reranked = await this.reranker.rerank(query, rerankCandidates, topK, params.signal);
      const byChunkId = new Map<string, KnowledgeChunkHit>();
      for (const entry of assembled) {
        byChunkId.set(entry.hit.chunkId, entry.hit);
      }

      const orderedHits: KnowledgeChunkHit[] = [];
      const pickedIds = new Set<string>();
      for (const rr of reranked) {
        const matched = byChunkId.get(rr.chunkId);
        if (matched && !pickedIds.has(rr.chunkId)) {
          pickedIds.add(rr.chunkId);
          orderedHits.push(matched);
        }
      }
      // If reranker returned fewer items than topK, backfill remaining by RRF order
      for (const entry of assembled) {
        if (orderedHits.length >= topK) {
          break;
        }
        if (!pickedIds.has(entry.hit.chunkId)) {
          pickedIds.add(entry.hit.chunkId);
          orderedHits.push(entry.hit);
        }
      }
      return orderedHits.slice(0, topK);
    }

    return assembled.slice(0, topK).map((entry) => entry.hit);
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
    const history = this.store.getLineageDocuments(lineageId, allowedTiers, projectId);
    const fromDoc = history.find((d) => d.docId === fromDocId);
    const toDoc = history.find((d) => d.docId === toDocId);
    if (!fromDoc || !toDoc) {
      return undefined;
    }

    const fromSections = this.store.listDocumentSections(fromDoc.docId);
    const toSections = this.store.listDocumentSections(toDoc.docId);

    const fromByPath = new Map(fromSections.map((s) => [s.sectionPath, s]));
    const toByPath = new Map(toSections.map((s) => [s.sectionPath, s]));

    const diffs: VersionSectionDiff[] = [];

    for (const [secPath, toSec] of toByPath) {
      const fromSec = fromByPath.get(secPath);
      if (!fromSec) {
        diffs.push({
          sectionPath: secPath,
          changeType: 'added',
          toSectionId: toSec.sectionId,
          toSnippet: summarizeSnippet(toSec.rawContent)
        });
      } else if (fromSec.rawContent.trim() !== toSec.rawContent.trim()) {
        diffs.push({
          sectionPath: secPath,
          changeType: 'modified',
          fromSectionId: fromSec.sectionId,
          toSectionId: toSec.sectionId,
          fromSnippet: summarizeSnippet(fromSec.rawContent),
          toSnippet: summarizeSnippet(toSec.rawContent)
        });
      }
    }

    for (const [secPath, fromSec] of fromByPath) {
      if (!toByPath.has(secPath)) {
        diffs.push({
          sectionPath: secPath,
          changeType: 'removed',
          fromSectionId: fromSec.sectionId,
          fromSnippet: summarizeSnippet(fromSec.rawContent)
        });
      }
    }

    return {
      lineageId,
      fromDoc,
      toDoc,
      sectionDiffs: diffs
    };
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
    const budget = Math.max(80, Math.floor(maxTokens));
    const summaries = this.store.listCatalogCollections(projectId, allowedTiers);

    const headerLines = [
      '# Available Knowledge Base Catalog',
      'Tools: kb_search (active by default; set asOfDate for point-in-time), kb_read_section (full verbatim section), kb_history (lineage & version diff).',
      'Always cite KB evidence inline as [[cite:docId#Lstart-Lend]].'
    ];

    if (summaries.length === 0) {
      return '';
    }

    const totalActiveDocs = summaries.reduce((acc, s) => acc + s.activeDocuments.length, 0);
    if (totalActiveDocs === 0) {
      return '';
    }

    const lines: string[] = [...headerLines];
    let usedTokens = estimateTextTokens(lines.join('\n'));

    const compareCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

    const normalizeGroup = (group: typeof summaries): typeof summaries =>
      [...group]
        .sort((a, b) => compareCodePoint(a.collection.collectionId, b.collection.collectionId))
        .map((entry) => ({
          collection: entry.collection,
          activeDocuments: [...entry.activeDocuments].sort((a, b) => {
            const linCmp = compareCodePoint(a.lineageId, b.lineageId);
            return linCmp !== 0 ? linCmp : compareCodePoint(a.docId, b.docId);
          })
        }));

    const globalCols = normalizeGroup(summaries.filter((s) => s.collection.scope === 'global'));
    const projectCols = normalizeGroup(summaries.filter((s) => s.collection.scope === 'project'));

    let renderedDocs = 0;
    let truncated = false;

    const appendGroup = (groupTitle: string, groupCols: typeof summaries): void => {
      if (groupCols.length === 0 || truncated) {
        return;
      }
      const groupHeader = `\n## ${groupTitle}`;
      const ghTokens = estimateTextTokens(groupHeader);
      if (usedTokens + ghTokens > budget - 16) {
        truncated = true;
        return;
      }
      lines.push(groupHeader);
      usedTokens += ghTokens;

      for (const entry of groupCols) {
        const colLine = `- [${entry.collection.collectionId}] ${entry.collection.name} (scope=${entry.collection.scope}, activeDocs=${entry.activeDocuments.length})`;
        const colTokens = estimateTextTokens(colLine);
        if (usedTokens + colTokens > budget - 16) {
          truncated = true;
          return;
        }
        lines.push(colLine);
        usedTokens += colTokens;

        for (const doc of entry.activeDocuments) {
          const topicsSuffix =
            doc.topHeadings.length > 0 ? ` — Topics: ${doc.topHeadings.join(', ')}` : '';
          const docLine = `  * [${doc.lineageId}] ${doc.title} ${doc.version} (effective=${doc.effectiveFrom}, tier=${doc.accessTier})${topicsSuffix}`;
          const docTokens = estimateTextTokens(docLine);
          if (usedTokens + docTokens > budget - 16) {
            truncated = true;
            return;
          }
          lines.push(docLine);
          usedTokens += docTokens;
          renderedDocs += 1;
        }
      }
    };

    appendGroup('Global Enterprise Knowledge', globalCols);
    appendGroup(`Project Knowledge (${projectId})`, projectCols);

    if (truncated && renderedDocs < totalActiveDocs) {
      lines.push(
        `... (+${totalActiveDocs - renderedDocs} more active documents omitted for Tier-0 budget; use kb_search to query all accessible collections.)`
      );
    }

    return lines.join('\n');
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
