import type { DatabaseSync } from 'node:sqlite';
import type { KnowledgeCitation, TemporalDocStatus } from '@fugue/protocol';
import type { ParsedSection } from '../chunker.js';
import {
  asNumber,
  asOptionalString,
  asString,
  chunkArray,
  DOC_ID_BATCH_SIZE,
  makePlaceholders,
  mapDocumentRow,
  type HydratedChunkRow,
  type KnowledgeSectionContent,
  type ReadSectionOptions,
  type SqlBindValue
} from './types.js';

export function countChunksByDocIdRecord(db: DatabaseSync, docId: string): number {
  const row = db
    .prepare('SELECT COUNT(*) AS cnt FROM kb_chunks WHERE doc_id = ?')
    .get(docId);
  return row ? asNumber(row['cnt'], 'cnt') : 0;
}

export function countSectionsByDocIdRecord(db: DatabaseSync, docId: string): number {
  const row = db
    .prepare('SELECT COUNT(*) AS cnt FROM kb_sections WHERE doc_id = ?')
    .get(docId);
  return row ? asNumber(row['cnt'], 'cnt') : 0;
}

export function getHydratedChunkRecords(
  db: DatabaseSync,
  chunkRowids: readonly number[]
): Map<number, HydratedChunkRow> {
  const out = new Map<number, HydratedChunkRow>();
  if (chunkRowids.length === 0) {
    return out;
  }

  for (const batch of chunkArray(chunkRowids, DOC_ID_BATCH_SIZE)) {
    const placeholders = makePlaceholders(batch.length);
    const rows = db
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

export function getSectionRecord(
  db: DatabaseSync,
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

  const docRow = db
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
  const secRow = db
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
  const chunkRows = db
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

export function listDocumentSectionRecords(db: DatabaseSync, docId: string): ParsedSection[] {
  const rows = db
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
