import type { DatabaseSync } from 'node:sqlite';
import {
  asNumber,
  asString,
  chunkArray,
  DOC_ID_BATCH_SIZE,
  makePlaceholders,
  MAX_FTS_TERMS,
  type CandidateDocumentFilter,
  type ExtractedQueryTerms,
  type LexicalSearchHit,
  type SqlBindValue
} from './types.js';

const CJK_STOP_SPLIT_REGEX =
  /(?:请问|根据|按照|关于|怎么|如何|什么|哪些|是否|是不是|可以|需要|应该|的|了|吗|呢|和|与|或|在|对|于|把|被)+/g;

/**
 * Escapes a literal term for SQLite FTS5 MATCH by wrapping in double quotes
 * and doubling internal quotes so hyphens (`-`), colons, and boolean keywords
 * (e.g., `SEC-2026-04`, `NOT`, `AND`) are never parsed as FTS5 operators.
 */
export function escapeFts5Phrase(term: string): string {
  const sanitized = term.replace(/[\u0000-\u001f\u007f]/g, '').replace(/"/g, '""');
  return `"${sanitized}"`;
}

export function extractFts5QueryTerms(rawQuery: string): ExtractedQueryTerms {
  const cleaned = rawQuery.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (cleaned.length === 0) {
    return { primaryTerms: [], cjkTrigrams: [], shortTerms: [] };
  }

  const primarySet = new Set<string>();
  const trigramSet = new Set<string>();
  const shortSet = new Set<string>();

  // 1. Preserve ASCII/alphanumeric compound tokens intact (e.g., SEC-2026-04, ISO-27701, v3.1)
  const codeTokens = cleaned.match(/[A-Za-z0-9]+(?:[-_./:][A-Za-z0-9]+)*/g) ?? [];
  for (const tok of codeTokens) {
    if (tok.length >= 3) {
      primarySet.add(tok);
    } else if (tok.length >= 1) {
      shortSet.add(tok);
    }
  }

  // 2. Extract CJK runs and split long conversational clauses into meaningful terms + trigrams
  const cjkRuns = cleaned.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length >= 3 && run.length <= 8) {
      primarySet.add(run);
    }

    const parts = run
      .split(CJK_STOP_SPLIT_REGEX)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);

    for (const part of parts) {
      if (part.length >= 3) {
        primarySet.add(part);
        if (part.length > 3) {
          for (let i = 0; i <= part.length - 3 && trigramSet.size < MAX_FTS_TERMS; i += 1) {
            trigramSet.add(part.slice(i, i + 3));
          }
        }
      } else if (part.length >= 2) {
        shortSet.add(part);
      }
    }

    if (run.length > 3) {
      for (let i = 0; i <= run.length - 3 && trigramSet.size < MAX_FTS_TERMS; i += 1) {
        trigramSet.add(run.slice(i, i + 3));
      }
    } else if (run.length >= 1 && run.length < 3) {
      shortSet.add(run);
    }
  }

  // Remove trigrams already covered verbatim in primarySet
  for (const p of primarySet) {
    trigramSet.delete(p);
  }

  return {
    primaryTerms: [...primarySet].slice(0, MAX_FTS_TERMS),
    cjkTrigrams: [...trigramSet].slice(0, MAX_FTS_TERMS),
    shortTerms: [...shortSet].slice(0, 12)
  };
}

function escapeSqlLikePattern(term: string): string {
  return term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/**
 * Hard SQL pre-filter enforcing:
 * - Workspace isolation: global OR current projectId
 * - Security clearance ACL: access_tier IN allowedTiers (fail-closed if empty)
 * - Deterministic temporal routing: status='active' by default, or [effective_from, effective_until) for asOfDate
 */
export function resolveCandidateDocIdRecords(
  db: DatabaseSync,
  filter: CandidateDocumentFilter
): string[] {
  const tiers = [...new Set(filter.allowedTiers)];
  if (tiers.length === 0) {
    return [];
  }

  const clauses: string[] = [];
  const params: SqlBindValue[] = [];

  if (filter.scope === 'global') {
    clauses.push("c.scope = 'global'");
  } else if (filter.scope === 'project') {
    clauses.push("c.scope = 'project' AND c.project_id = ?");
    params.push(filter.projectId);
  } else {
    clauses.push("(c.scope = 'global' OR (c.scope = 'project' AND c.project_id = ?))");
    params.push(filter.projectId);
  }

  clauses.push(`d.access_tier IN (${makePlaceholders(tiers.length)})`);
  params.push(...tiers);

  if (filter.lineageId !== undefined && filter.lineageId.trim().length > 0) {
    clauses.push('d.lineage_id = ?');
    params.push(filter.lineageId.trim());
  }

  if (filter.asOfDate !== undefined && filter.asOfDate.trim().length > 0) {
    const asOf = filter.asOfDate.trim();
    clauses.push(
      "d.status != 'archived' AND d.effective_from <= ? AND (d.effective_until IS NULL OR d.effective_until > ?)"
    );
    params.push(asOf, asOf);
  } else {
    clauses.push("d.status = 'active'");
  }

  const sql = `
    SELECT d.doc_id
    FROM kb_documents d
    INNER JOIN kb_collections c ON c.collection_id = d.collection_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY d.doc_id ASC
  `;
  const rows = db.prepare(sql).all(...params);
  return rows.map((row) => asString(row['doc_id'], 'doc_id'));
}

export function searchLexicalRecords(
  db: DatabaseSync,
  query: string,
  candidateDocIds: readonly string[],
  topK: number
): LexicalSearchHit[] {
  if (candidateDocIds.length === 0 || topK <= 0) {
    return [];
  }

  const { primaryTerms, cjkTrigrams, shortTerms } = extractFts5QueryTerms(query);
  const seen = new Set<number>();
  const results: LexicalSearchHit[] = [];

  const runFtsQuery = (terms: readonly string[], limit: number): LexicalSearchHit[] => {
    if (terms.length === 0 || limit <= 0) {
      return [];
    }
    const matchExpr = terms.map(escapeFts5Phrase).join(' OR ');
    const collected: LexicalSearchHit[] = [];

    for (const docBatch of chunkArray(candidateDocIds, DOC_ID_BATCH_SIZE)) {
      const placeholders = makePlaceholders(docBatch.length);
      try {
        const rows = db
          .prepare(`
            SELECT
              c.chunk_rowid,
              bm25(kb_chunks_fts) AS bm25_score
            FROM kb_chunks_fts
            INNER JOIN kb_chunks c ON c.chunk_rowid = kb_chunks_fts.rowid
            WHERE kb_chunks_fts MATCH ?
              AND c.doc_id IN (${placeholders})
            ORDER BY bm25_score ASC, c.chunk_rowid ASC
            LIMIT ?
          `)
          .all(matchExpr, ...docBatch, limit);

        for (const row of rows) {
          collected.push({
            chunkRowid: asNumber(row['chunk_rowid'], 'chunk_rowid'),
            bm25Score: asNumber(row['bm25_score'], 'bm25_score')
          });
        }
      } catch {
        // Guard against malformed FTS5 expressions so retrieval gracefully degrades
        return [];
      }
    }

    collected.sort((a, b) => {
      if (a.bm25Score !== b.bm25Score) {
        return a.bm25Score - b.bm25Score;
      }
      return a.chunkRowid - b.chunkRowid;
    });
    return collected.slice(0, limit);
  };

  // Stage 1: High-precision intact tokens (codes like SEC-2026-04 & meaningful phrases)
  if (primaryTerms.length > 0) {
    for (const hit of runFtsQuery(primaryTerms, topK)) {
      if (!seen.has(hit.chunkRowid)) {
        seen.add(hit.chunkRowid);
        results.push(hit);
      }
    }
  }

  // Stage 2: CJK trigram expansion when intact phrases didn't fill topK
  if (results.length < topK && cjkTrigrams.length > 0) {
    for (const hit of runFtsQuery(cjkTrigrams, topK)) {
      if (!seen.has(hit.chunkRowid)) {
        seen.add(hit.chunkRowid);
        results.push(hit);
        if (results.length >= topK) {
          break;
        }
      }
    }
  }

  // Stage 3: Short-token (< 3 chars, e.g., 2-char CJK words) LIKE fallback within ACL candidate set
  if (results.length === 0) {
    const fallbackTerms = (shortTerms.length > 0 ? shortTerms : primaryTerms).slice(0, 8);
    if (fallbackTerms.length > 0) {
      const likeHits: Array<{ chunkRowid: number; matchCount: number }> = [];
      const likeClauses = fallbackTerms.map(() => "LOWER(c.contextual_text) LIKE ? ESCAPE '\\'");
      const likePatterns = fallbackTerms.map((t) => `%${escapeSqlLikePattern(t.toLowerCase())}%`);

      for (const docBatch of chunkArray(candidateDocIds, DOC_ID_BATCH_SIZE)) {
        const placeholders = makePlaceholders(docBatch.length);
        const rows = db
          .prepare(`
            SELECT c.chunk_rowid, LOWER(c.contextual_text) AS lower_text
            FROM kb_chunks c
            WHERE c.doc_id IN (${placeholders})
              AND (${likeClauses.join(' OR ')})
            LIMIT ?
          `)
          .all(...docBatch, ...likePatterns, topK * 2);

        for (const row of rows) {
          const chunkRowid = asNumber(row['chunk_rowid'], 'chunk_rowid');
          const lowerText = asString(row['lower_text'], 'lower_text');
          let matchCount = 0;
          for (const term of fallbackTerms) {
            if (lowerText.includes(term.toLowerCase())) {
              matchCount += 1;
            }
          }
          likeHits.push({ chunkRowid, matchCount });
        }
      }

      likeHits.sort((a, b) => {
        if (b.matchCount !== a.matchCount) {
          return b.matchCount - a.matchCount;
        }
        return a.chunkRowid - b.chunkRowid;
      });

      for (const hit of likeHits.slice(0, topK)) {
        if (!seen.has(hit.chunkRowid)) {
          seen.add(hit.chunkRowid);
          results.push({ chunkRowid: hit.chunkRowid, bm25Score: -hit.matchCount });
        }
      }
    }
  }

  return results.slice(0, topK);
}
