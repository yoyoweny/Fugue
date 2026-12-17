import type { AccessClearanceTier } from '@fugue/protocol';
import { estimateTextTokens } from '../chunker.js';
import type { SqliteKnowledgeStore } from '../store.js';
import type { LineageVersionComparison, VersionSectionDiff } from './types.js';

export const DEFAULT_CATALOG_MAX_TOKENS = 350;

function summarizeSnippet(text: string, maxChars = 140): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxChars) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxChars - 1)}…`;
}

export function compareLineageVersions(
  store: SqliteKnowledgeStore,
  lineageId: string,
  fromDocId: string,
  toDocId: string,
  allowedTiers: readonly AccessClearanceTier[],
  projectId?: string
): LineageVersionComparison | undefined {
  const history = store.getLineageDocuments(lineageId, allowedTiers, projectId);
  const fromDoc = history.find((d) => d.docId === fromDocId);
  const toDoc = history.find((d) => d.docId === toDocId);
  if (!fromDoc || !toDoc) {
    return undefined;
  }

  const fromSections = store.listDocumentSections(fromDoc.docId);
  const toSections = store.listDocumentSections(toDoc.docId);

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
export function buildTier0CatalogMap(
  store: SqliteKnowledgeStore,
  projectId: string,
  allowedTiers: readonly AccessClearanceTier[],
  maxTokens = DEFAULT_CATALOG_MAX_TOKENS
): string {
  const budget = Math.max(80, Math.floor(maxTokens));
  const summaries = store.listCatalogCollections(projectId, allowedTiers);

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
