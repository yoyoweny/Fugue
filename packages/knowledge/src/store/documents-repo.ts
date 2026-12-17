import type { DatabaseSync } from 'node:sqlite';
import type { AccessClearanceTier, KnowledgeDocumentMeta } from '@fugue/protocol';
import {
  makePlaceholders,
  mapDocumentRow,
  type InsertDocumentTransactionParams,
  type InsertDocumentTransactionResult,
  type ListDocumentsOptions,
  type SqlBindValue,
  type VectorIndexBackend,
  type VectorUpsertEntry
} from './types.js';

export function listDocumentRecords(
  db: DatabaseSync,
  collectionId: string,
  options?: ListDocumentsOptions
): KnowledgeDocumentMeta[] {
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

  const rows = db
    .prepare(`
      SELECT * FROM kb_documents
      WHERE ${clauses.join(' AND ')}
      ORDER BY lineage_id ASC, effective_from DESC, doc_id ASC
    `)
    .all(...params);
  return rows.map((row) => mapDocumentRow(row));
}

export function getDocumentRecord(
  db: DatabaseSync,
  docId: string
): KnowledgeDocumentMeta | undefined {
  const row = db.prepare('SELECT * FROM kb_documents WHERE doc_id = ?').get(docId);
  return row ? mapDocumentRow(row) : undefined;
}

export function getActiveDocumentsByLineageRecords(
  db: DatabaseSync,
  collectionId: string,
  lineageId: string
): KnowledgeDocumentMeta[] {
  const rows = db
    .prepare(`
      SELECT * FROM kb_documents
      WHERE collection_id = ? AND lineage_id = ? AND status = 'active'
      ORDER BY effective_from DESC, indexed_at DESC
    `)
    .all(collectionId, lineageId);
  return rows.map((row) => mapDocumentRow(row));
}

export function deleteDocumentRecord(
  db: DatabaseSync,
  vectorBackend: VectorIndexBackend,
  docId: string
): boolean {
  // Explicit chunk deletion ensures kb_chunks_ad trigger cleans kb_chunks_fts cleanly
  vectorBackend.deleteByDocId(db, docId);
  db.prepare('DELETE FROM kb_chunks WHERE doc_id = ?').run(docId);
  db.prepare('DELETE FROM kb_sections WHERE doc_id = ?').run(docId);
  const res = db.prepare('DELETE FROM kb_documents WHERE doc_id = ?').run(docId);
  return Number(res.changes) > 0;
}

/**
 * Atomically transitions any previous active document in the same `(collection_id, lineage_id)`
 * to `superseded` (populating `effective_until`), inserts the new document + sections + chunks,
 * populates FTS5 via triggers, and writes normalized/quantized vectors into `kb_chunks_vec`.
 * Caller must invoke inside a SQLite transaction.
 */
export function insertDocumentWithContentRecord(
  db: DatabaseSync,
  vectorBackend: VectorIndexBackend,
  params: InsertDocumentTransactionParams
): InsertDocumentTransactionResult {
  const incoming = { ...params.doc };
  let supersededDocId: string | undefined;

  // 1. If overwriting an existing docId, clean its old chunks/sections cleanly first
  const existingSameId = getDocumentRecord(db, incoming.docId);
  if (existingSameId) {
    vectorBackend.deleteByDocId(db, incoming.docId);
    db.prepare('DELETE FROM kb_chunks WHERE doc_id = ?').run(incoming.docId);
    db.prepare('DELETE FROM kb_sections WHERE doc_id = ?').run(incoming.docId);
    db.prepare('DELETE FROM kb_documents WHERE doc_id = ?').run(incoming.docId);
  }

  // 2. When ingesting an active version, atomically supersede previous active doc(s) of the lineage
  if (incoming.status === 'active') {
    const activeDocs = getActiveDocumentsByLineageRecords(
      db,
      incoming.collectionId,
      incoming.lineageId
    );
    const prevActive = activeDocs[0];
    if (prevActive) {
      supersededDocId = prevActive.docId;
      if (incoming.supersedesDocId === undefined) {
        incoming.supersedesDocId = prevActive.docId;
      }
      const updatePrev = db.prepare(`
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
  db.prepare(`
      INSERT INTO kb_documents (
        doc_id, collection_id, lineage_id, title, version, status,
        effective_from, effective_until, supersedes_doc_id, change_summary,
        access_tier, source_uri, file_sha256, indexed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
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
  const insertSection = db.prepare(`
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
  const insertChunk = db.prepare(`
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
  vectorBackend.upsertVectors(db, vectorEntries);

  const result: InsertDocumentTransactionResult = {
    doc: incoming,
    chunkCount: params.chunks.length,
    sectionCount: params.sections.length
  };
  if (supersededDocId !== undefined) {
    result.supersededDocId = supersededDocId;
  }
  return result;
}

export function getLineageDocumentRecords(
  db: DatabaseSync,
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

  const rows = db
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
