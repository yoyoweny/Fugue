import {
  resolveAllowedClearanceTiers,
  type AccessClearanceTier,
  type KnowledgeChunkHit,
  type KnowledgeScope,
  type ModelTrustDomain,
  type SandboxedTool,
  type ToolExecutionContext,
  type ToolExecutionResult
} from '@fugue/protocol';
import type { TemporalKnowledgeEngine } from '../engine.js';

export interface KnowledgeToolBindingOptions {
  /** Workspace projectId enforced at SQL layer (cannot be overridden by model arguments). */
  projectId: string;
  /** Clearance tiers enforced at SQL layer (cannot be overridden by model arguments). */
  allowedTiers: AccessClearanceTier[];
}

export interface TrustDomainKnowledgeToolOptions {
  /** Workspace projectId enforced at SQL layer (cannot be overridden by model arguments). */
  projectId: string;
  /** Model trust domain resolving default clearance tiers via resolveAllowedClearanceTiers(). */
  trustDomain: ModelTrustDomain;
  /**
   * Optional explicit clearance subset. Intersected with the trustDomain ceiling so
   * `public_cloud` / `external_bridge` runtimes can never escalate to `confidential`.
   */
  allowedTiersOverride?: readonly AccessClearanceTier[];
}

/**
 * Resolves effective KB clearance tiers for a model trust domain, monotonically intersecting
 * any optional override with `resolveAllowedClearanceTiers(trustDomain)` to prevent privilege escalation.
 */
export function resolveEffectiveClearanceTiers(
  trustDomain: ModelTrustDomain,
  allowedTiersOverride?: readonly AccessClearanceTier[]
): AccessClearanceTier[] {
  const domainCeiling = resolveAllowedClearanceTiers(trustDomain);
  if (allowedTiersOverride === undefined) {
    return domainCeiling;
  }
  const overrideSet = new Set<AccessClearanceTier>(allowedTiersOverride);
  return domainCeiling.filter((tier) => overrideSet.has(tier));
}

const ISO_DATE_PREFIX_REGEX = /^\d{4}-\d{2}-\d{2}(?:$|T)/;

export function formatCitationTag(docId: string, startLine: number, endLine: number): string {
  return `[[cite:${docId}#L${startLine}-L${endLine}]]`;
}

function formatSearchHits(hits: readonly KnowledgeChunkHit[], query: string, asOfDate?: string): string {
  if (hits.length === 0) {
    const modeNote = asOfDate ? ` (asOfDate=${asOfDate})` : ' (status=active)';
    return `No matching knowledge chunks found for query "${query}"${modeNote}.`;
  }

  const headerMode = asOfDate ? `historical snapshot asOfDate=${asOfDate}` : 'current active versions only';
  const blocks: string[] = [
    `Found ${hits.length} knowledge hit(s) for "${query}" [${headerMode}]:`
  ];

  for (let i = 0; i < hits.length; i += 1) {
    const hit = hits[i];
    if (!hit) {
      continue;
    }
    const c = hit.citation;
    const citeTag = formatCitationTag(c.docId, c.startLine, c.endLine);
    const effectiveRange = c.effectiveUntil
      ? `${c.effectiveFrom}..${c.effectiveUntil}`
      : `${c.effectiveFrom}..present`;
    const rankMeta = [
      `rrf=${hit.scoreRrf.toFixed(5)}`,
      hit.lexicalRank !== undefined ? `lexRank=#${hit.lexicalRank}` : 'lexRank=-',
      hit.vectorRank !== undefined ? `vecRank=#${hit.vectorRank}` : 'vecRank=-'
    ].join(', ');

    blocks.push(
      [
        `### Hit ${i + 1} ${citeTag}`,
        `- docId: ${c.docId} | lineageId: ${c.lineageId} | version: ${c.version} | status: ${c.status} | effective: ${effectiveRange}`,
        `- title: ${c.title}`,
        `- sectionId: ${c.sectionId} | sectionPath: ${c.sectionPath} | lines: L${c.startLine}-L${c.endLine}`,
        `- retrieval: ${rankMeta}`,
        '```markdown',
        hit.content,
        '```'
      ].join('\n')
    );
  }

  blocks.push(
    'Use kb_read_section({ docId, sectionId }) to expand a complete verbatim section, or kb_history({ lineageId }) to inspect version revisions.'
  );
  return blocks.join('\n\n');
}

export function createKbSearchTool(
  engine: TemporalKnowledgeEngine,
  binding: KnowledgeToolBindingOptions
): SandboxedTool {
  const lockedTiers = [...binding.allowedTiers];

  return {
    definition: {
      name: 'kb_search',
      description:
        'Hybrid lexical (FTS5 BM25) + semantic vector (RRF) search over enterprise global and current-project knowledge bases. Searches active policies/docs by default; pass asOfDate (YYYY-MM-DD) for point-in-time historical lookup. Returns full citation metadata and inline [[cite:docId#Lstart-Lend]] tags.',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Search query text, clause code (e.g., SEC-2026-04), or semantic question.'
          },
          scope: {
            type: 'string',
            enum: ['global', 'project'],
            description: 'Optional filter restricting search to only global or only current project collections.'
          },
          lineageId: {
            type: 'string',
            description: 'Optional lineageId to restrict search to a single policy/document family.'
          },
          asOfDate: {
            type: 'string',
            description:
              'Optional ISO date (YYYY-MM-DD) to query the policy version that was effective on that historical date.'
          },
          topK: {
            type: 'integer',
            minimum: 1,
            maximum: 20,
            description: 'Maximum number of fused chunks to return (default: 6).'
          }
        },
        required: ['query'],
        additionalProperties: false
      },
      defaultPermission: 'auto_allow',
      readOnly: true
    },

    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      if (ctx.signal?.aborted) {
        return { ok: false, output: 'ABORTED: kb_search was aborted.' };
      }

      const rawQuery = args['query'];
      if (typeof rawQuery !== 'string' || rawQuery.trim().length === 0) {
        return { ok: false, output: 'INVALID_ARGS: "query" must be a non-empty string.' };
      }

      let scope: KnowledgeScope | undefined;
      if (args['scope'] !== undefined) {
        if (args['scope'] !== 'global' && args['scope'] !== 'project') {
          return { ok: false, output: 'INVALID_ARGS: "scope" must be "global" or "project".' };
        }
        scope = args['scope'];
      }

      let lineageId: string | undefined;
      if (args['lineageId'] !== undefined) {
        if (typeof args['lineageId'] !== 'string' || args['lineageId'].trim().length === 0) {
          return { ok: false, output: 'INVALID_ARGS: "lineageId" must be a non-empty string.' };
        }
        lineageId = args['lineageId'].trim();
      }

      let asOfDate: string | undefined;
      if (args['asOfDate'] !== undefined) {
        if (
          typeof args['asOfDate'] !== 'string' ||
          !ISO_DATE_PREFIX_REGEX.test(args['asOfDate'].trim())
        ) {
          return {
            ok: false,
            output: 'INVALID_ARGS: "asOfDate" must be an ISO date string (YYYY-MM-DD).'
          };
        }
        asOfDate = args['asOfDate'].trim();
      }

      let topK: number | undefined;
      if (args['topK'] !== undefined) {
        const rawTopK = args['topK'];
        if (typeof rawTopK !== 'number' || !Number.isInteger(rawTopK) || rawTopK < 1 || rawTopK > 20) {
          return {
            ok: false,
            output: 'INVALID_ARGS: "topK" must be an integer between 1 and 20.'
          };
        }
        topK = rawTopK;
      }

      try {
        const hits = await engine.search({
          projectId: binding.projectId,
          allowedTiers: lockedTiers,
          query: rawQuery.trim(),
          scope,
          lineageId,
          asOfDate,
          topK,
          signal: ctx.signal
        });
        return {
          ok: true,
          output: formatSearchHits(hits, rawQuery.trim(), asOfDate)
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, output: `KB_SEARCH_ERROR: ${message}` };
      }
    }
  };
}
