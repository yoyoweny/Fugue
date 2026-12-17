import type { DatabaseSync } from 'node:sqlite';
import type { AccessClearanceTier, KnowledgeCollection } from '@fugue/protocol';
import {
  asString,
  makePlaceholders,
  mapCollectionRow,
  type CatalogCollectionSummary,
  type CatalogDocumentSummary,
  type CreateCollectionInput,
  type ListCollectionsFilter,
  type SqlBindValue,
  type VectorIndexBackend
} from './types.js';

export function createCollectionRecord(
  db: DatabaseSync,
  input: CreateCollectionInput
): KnowledgeCollection {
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
  db.prepare(`
      INSERT INTO kb_collections (
        collection_id, name, scope, project_id, default_tier,
        embedding_model, embedding_dim, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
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

export function getCollectionRecord(
  db: DatabaseSync,
  collectionId: string
): KnowledgeCollection | undefined {
  const row = db
    .prepare('SELECT * FROM kb_collections WHERE collection_id = ?')
    .get(collectionId);
  return row ? mapCollectionRow(row) : undefined;
}

export function upsertCollectionRecord(
  db: DatabaseSync,
  input: CreateCollectionInput
): KnowledgeCollection {
  const existing = getCollectionRecord(db, input.collectionId);
  if (existing) {
    if (existing.embeddingDim !== input.embeddingDim) {
      throw new RangeError(
        `Collection "${input.collectionId}" already exists with embeddingDim=${existing.embeddingDim}, cannot change to ${input.embeddingDim}.`
      );
    }
    return existing;
  }
  return createCollectionRecord(db, input);
}

export function listCollectionRecords(
  db: DatabaseSync,
  filter?: ListCollectionsFilter
): KnowledgeCollection[] {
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
  const rows = db
    .prepare(`SELECT * FROM kb_collections ${whereSql} ORDER BY collection_id ASC`)
    .all(...params);
  return rows.map((row) => mapCollectionRow(row));
}

export function deleteCollectionRecord(
  db: DatabaseSync,
  vectorBackend: VectorIndexBackend,
  collectionId: string
): boolean {
  // Explicitly delete child chunks & sections first so kb_chunks_ad triggers keep FTS5 synchronized
  const docRows = db
    .prepare('SELECT doc_id FROM kb_documents WHERE collection_id = ?')
    .all(collectionId);
  for (const row of docRows) {
    const docId = asString(row['doc_id'], 'doc_id');
    vectorBackend.deleteByDocId(db, docId);
    db.prepare('DELETE FROM kb_chunks WHERE doc_id = ?').run(docId);
    db.prepare('DELETE FROM kb_sections WHERE doc_id = ?').run(docId);
  }
  const res = db
    .prepare('DELETE FROM kb_collections WHERE collection_id = ?')
    .run(collectionId);
  return Number(res.changes) > 0;
}

export function listCatalogCollectionRecords(
  db: DatabaseSync,
  projectId: string,
  allowedTiers: readonly AccessClearanceTier[]
): CatalogCollectionSummary[] {
  const tiers = [...new Set(allowedTiers)].sort();
  if (tiers.length === 0) {
    return [];
  }

  const collections = listCollectionRecords(db, { projectId });
  const summaries: CatalogCollectionSummary[] = [];
  const tierPlaceholders = makePlaceholders(tiers.length);

  for (const collection of collections) {
    const docRows = db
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
      const headingRows = db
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
