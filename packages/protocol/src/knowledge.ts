export type KnowledgeScope = 'global' | 'project';

export type AccessClearanceTier = 'public' | 'internal' | 'confidential';

export type ModelTrustDomain =
  | 'private_local'
  | 'enterprise_lan'
  | 'public_cloud'
  | 'external_bridge';

/**
 * Resolves the default KB clearance tiers allowed for a model trust domain.
 * Private local and enterprise LAN models may access `confidential` documents;
 * public cloud and external bridged runtimes are restricted to `public` and `internal`.
 */
export function resolveAllowedClearanceTiers(
  trustDomain: ModelTrustDomain
): AccessClearanceTier[] {
  if (trustDomain === 'private_local' || trustDomain === 'enterprise_lan') {
    return ['public', 'internal', 'confidential'];
  }
  return ['public', 'internal'];
}

export type TemporalDocStatus = 'active' | 'superseded' | 'archived';

export interface KnowledgeCollection {
  collectionId: string;
  name: string;
  scope: KnowledgeScope;
  projectId?: string;
  defaultTier: AccessClearanceTier;
  embeddingModel: string;
  embeddingDim: number;
  createdAt: number;
}

export interface KnowledgeDocumentMeta {
  docId: string;
  collectionId: string;
  lineageId: string;
  title: string;
  version: string;
  status: TemporalDocStatus;
  effectiveFrom: string;
  effectiveUntil?: string;
  supersedesDocId?: string;
  changeSummary?: string;
  accessTier: AccessClearanceTier;
  sourceUri: string;
  fileSha256: string;
  indexedAt: number;
}

export interface KnowledgeCitation {
  docId: string;
  lineageId: string;
  title: string;
  version: string;
  status: TemporalDocStatus;
  effectiveFrom: string;
  effectiveUntil?: string;
  sectionId: string;
  sectionPath: string;
  startLine: number;
  endLine: number;
}

export interface KnowledgeChunkHit {
  chunkId: string;
  scoreRrf: number;
  lexicalRank?: number;
  vectorRank?: number;
  content: string;
  citation: KnowledgeCitation;
}

export interface RrfScoreOptions {
  lexicalRank?: number;
  vectorRank?: number;
  k?: number;
  lexicalWeight?: number;
  vectorWeight?: number;
}

/**
 * Scale-invariant Reciprocal Rank Fusion (RRF) combining FTS5 BM25 rank
 * and sqlite-vec cosine similarity rank.
 */
export function computeRrfScore(options: RrfScoreOptions): number {
  const k = options.k ?? 60;
  const wLex = options.lexicalWeight ?? 1.0;
  const wVec = options.vectorWeight ?? 1.0;

  let score = 0;
  if (options.lexicalRank !== undefined && options.lexicalRank > 0) {
    score += wLex / (k + options.lexicalRank);
  }
  if (options.vectorRank !== undefined && options.vectorRank > 0) {
    score += wVec / (k + options.vectorRank);
  }
  return score;
}
