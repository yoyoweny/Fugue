import { computeRrfScore, type KnowledgeChunkHit } from '@fugue/protocol';
import type { RerankCandidate, RerankerProvider } from '../embedding.js';
import type { SqliteKnowledgeStore } from '../store.js';
import type { TemporalKnowledgeQuery } from './types.js';

const ISO_DATE_PREFIX_REGEX = /^\d{4}-\d{2}-\d{2}(?:$|T)/;

export interface RetrievalPipelineConfig {
  store: SqliteKnowledgeStore;
  reranker?: RerankerProvider;
  channelTopK: number;
  defaultTopK: number;
  rerankPoolSize: number;
  defaultRrfK: number;
  defaultLexicalWeight: number;
  defaultVectorWeight: number;
  embedQueryCached: (query: string, signal?: AbortSignal) => Promise<Float32Array>;
}

interface FusedEntry {
  chunkRowid: number;
  scoreRrf: number;
  lexicalRank?: number;
  vectorRank?: number;
}

export async function executeHybridRetrieval(
  config: RetrievalPipelineConfig,
  params: TemporalKnowledgeQuery
): Promise<KnowledgeChunkHit[]> {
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

  const topK = Math.max(1, Math.min(100, Math.floor(params.topK ?? config.defaultTopK)));

  // 1. Hard SQL ACL + Workspace Scope + Temporal pre-filtering
  const candidateDocIds = config.store.resolveCandidateDocIds({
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
  const channelLimit = Math.max(config.channelTopK, topK * 3);
  const [lexicalHits, vectorHits] = await Promise.all([
    Promise.resolve().then(() => config.store.searchLexical(query, candidateDocIds, channelLimit)),
    config
      .embedQueryCached(query, params.signal)
      .then((queryVec) =>
        config.store.searchVectorAsync(queryVec, candidateDocIds, channelLimit, params.signal)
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
  const rrfK = params.rrfK ?? config.defaultRrfK;
  const lexicalWeight = params.lexicalWeight ?? config.defaultLexicalWeight;
  const vectorWeight = params.vectorWeight ?? config.defaultVectorWeight;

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

  const poolSize = config.reranker ? Math.max(topK, config.rerankPoolSize) : topK;
  const pool = fused.slice(0, poolSize);
  const hydratedMap = config.store.getHydratedChunks(pool.map((p) => p.chunkRowid));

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
  if (config.reranker && assembled.length > 1) {
    const rerankCandidates: RerankCandidate[] = assembled.map((entry) => ({
      chunkId: entry.hit.chunkId,
      content: entry.hit.content,
      contextualText: entry.contextualText,
      initialScore: entry.hit.scoreRrf
    }));
    const reranked = await config.reranker.rerank(query, rerankCandidates, topK, params.signal);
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
