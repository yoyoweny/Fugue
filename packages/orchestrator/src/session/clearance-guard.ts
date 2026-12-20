import path from 'node:path';
import type { TemporalKnowledgeEngine } from '@fugue/knowledge';
import {
  resolveAllowedClearanceTiers,
  type AccessClearanceTier,
  type CanonicalMessage,
  type ContentBlock,
  type ModelProfile
} from '@fugue/protocol';
import { cloneCanonicalBlock, cloneCanonicalMessages } from './message-helpers.js';
import type { AgentSessionState } from './types.js';

export const CLEARANCE_RANK: Readonly<Record<AccessClearanceTier, number>> = {
  public: 0,
  internal: 1,
  confidential: 2
};

export function maxClearanceRank(tiers: readonly AccessClearanceTier[]): number {
  let maxRank = -1;
  for (const tier of tiers) {
    const rank = CLEARANCE_RANK[tier] ?? -1;
    if (rank > maxRank) {
      maxRank = rank;
    }
  }
  return maxRank;
}

export function dedupeTiers(tiers: readonly AccessClearanceTier[]): AccessClearanceTier[] {
  const seen = new Set<AccessClearanceTier>();
  const out: AccessClearanceTier[] = [];
  for (const tier of tiers) {
    if (!seen.has(tier)) {
      seen.add(tier);
      out.push(tier);
    }
  }
  return out;
}

export function toTierOverrideMap(
  input?:
    | ReadonlyMap<string, readonly AccessClearanceTier[]>
    | Record<string, readonly AccessClearanceTier[]>
): Map<string, AccessClearanceTier[]> {
  const out = new Map<string, AccessClearanceTier[]>();
  if (!input) {
    return out;
  }
  if (input instanceof Map) {
    for (const [k, v] of input.entries()) {
      out.set(k, dedupeTiers(v));
    }
    return out;
  }
  for (const [k, v] of Object.entries(input)) {
    out.set(k, dedupeTiers(v));
  }
  return out;
}

export function resolveAllowedClearanceTiersForAgent(params: {
  projectId: string;
  agentId: string;
  model: ModelProfile;
  agentOverrides: ReadonlyMap<string, readonly AccessClearanceTier[]>;
  projectOverrides: ReadonlyMap<string, readonly AccessClearanceTier[]>;
}): AccessClearanceTier[] {
  const agentOverride = params.agentOverrides.get(params.agentId);
  if (agentOverride) {
    return [...agentOverride];
  }
  const projectOverride = params.projectOverrides.get(params.projectId);
  if (projectOverride) {
    return [...projectOverride];
  }
  return resolveAllowedClearanceTiers(params.model.trustDomain ?? 'public_cloud');
}

function extractArtifactIdsFromText(text: string): string[] {
  const found: string[] = [];
  const regex = /artifact=([A-Za-z0-9_.-]+)/g;
  let match: RegExpExecArray | null = regex.exec(text);
  while (match !== null) {
    if (match[1]) {
      found.push(match[1]);
    }
    match = regex.exec(text);
  }
  return found;
}

export function detectExceedingClearanceTier(
  text: string,
  allowedTierSet: ReadonlySet<AccessClearanceTier>,
  docClearances: ReadonlyMap<string, AccessClearanceTier>,
  lineageClearances: ReadonlyMap<string, AccessClearanceTier>
): AccessClearanceTier | undefined {
  if (!text) {
    return undefined;
  }
  for (const [docId, tier] of docClearances.entries()) {
    if (!allowedTierSet.has(tier) && docId.length > 0 && text.includes(docId)) {
      return tier;
    }
  }
  for (const [lineageId, tier] of lineageClearances.entries()) {
    if (!allowedTierSet.has(tier) && lineageId.length > 0 && text.includes(lineageId)) {
      return tier;
    }
  }
  if (
    !allowedTierSet.has('confidential') &&
    /(?:\btier\s*[:=]\s*["']?confidential\b|\baccessTier["']?\s*[:=]\s*["']?confidential["']?|\[(?:clearance|kb)\s*[:=]\s*confidential\])/i.test(
      text
    )
  ) {
    return 'confidential';
  }
  if (
    !allowedTierSet.has('internal') &&
    /(?:\btier\s*[:=]\s*["']?internal\b|\baccessTier["']?\s*[:=]\s*["']?internal["']?|\[(?:clearance|kb)\s*[:=]\s*internal\])/i.test(
      text
    )
  ) {
    return 'internal';
  }
  return undefined;
}

/**
 * P1-16: Produces a non-destructive clearance-redacted copy of historical `CanonicalMessage[]`
 * before each outbound LLM request or recall query so switching mid-conversation from a
 * high-clearance model to a lower-clearance model never leaks restricted KB outputs or artifacts.
 */
export function sanitizeMessagesForModelClearance(params: {
  messages: readonly CanonicalMessage[];
  allowedTiers: readonly AccessClearanceTier[];
  activeModelId: string;
  docClearances: ReadonlyMap<string, AccessClearanceTier>;
  lineageClearances: ReadonlyMap<string, AccessClearanceTier>;
}): { messages: CanonicalMessage[]; blockedArtifactIds: Map<string, AccessClearanceTier> } {
  const allowedSet = new Set<AccessClearanceTier>(params.allowedTiers);
  const blockedArtifactIds = new Map<string, AccessClearanceTier>();

  if (allowedSet.has('public') && allowedSet.has('internal') && allowedSet.has('confidential')) {
    return { messages: cloneCanonicalMessages(params.messages), blockedArtifactIds };
  }

  const allowedLabel = params.allowedTiers.length > 0 ? params.allowedTiers.join(', ') : 'none';
  const redactedRunTurnIndices = new Map<number, AccessClearanceTier>();
  const recordTurnTaint = (turnIndex: number, tier: AccessClearanceTier): void => {
    const prev = redactedRunTurnIndices.get(turnIndex);
    if (!prev || CLEARANCE_RANK[tier] > CLEARANCE_RANK[prev]) redactedRunTurnIndices.set(turnIndex, tier);
  };

  const recordBlockedArtifact = (block: { content?: string; archivedArtifactPath?: string }, tier: AccessClearanceTier): void => {
    for (const artId of block.content ? extractArtifactIdsFromText(block.content) : []) {
      const stem = artId.replace(/\.(txt|log)$/i, '');
      blockedArtifactIds.set(artId, tier);
      if (stem) blockedArtifactIds.set(stem, tier);
    }
    if (block.archivedArtifactPath) {
      const base = path.basename(block.archivedArtifactPath);
      const stem = base.replace(/\.(txt|log)$/i, '').replace(/\.[^.]+$/, '');
      if (base) blockedArtifactIds.set(base, tier);
      if (stem) blockedArtifactIds.set(stem, tier);
    }
  };

  for (const msg of params.messages) {
    for (const block of msg.blocks) {
      if (block.type === 'tool_result') {
        const tier = detectExceedingClearanceTier(
          block.content, allowedSet, params.docClearances, params.lineageClearances
        );
        if (tier) {
          recordTurnTaint(msg.turnIndex, tier);
          recordBlockedArtifact(block, tier);
        }
      } else if (block.type === 'tool_call') {
        const tier = detectExceedingClearanceTier(
          JSON.stringify(block.args), allowedSet, params.docClearances, params.lineageClearances
        );
        if (tier) recordTurnTaint(msg.turnIndex, tier);
      } else if (block.type === 'text') {
        const tier = detectExceedingClearanceTier(
          block.text, allowedSet, params.docClearances, params.lineageClearances
        );
        if (tier) {
          recordTurnTaint(msg.turnIndex, tier);
          recordBlockedArtifact({ content: block.text }, tier);
        }
      } else if (block.type === 'thinking') {
        const tier = detectExceedingClearanceTier(
          block.thinking, allowedSet, params.docClearances, params.lineageClearances
        );
        if (tier) recordTurnTaint(msg.turnIndex, tier);
      }
    }
  }

  let activeTaintedTier: AccessClearanceTier | undefined;
  const escalateTaint = (tier: AccessClearanceTier | undefined): void => {
    if (tier && (!activeTaintedTier || CLEARANCE_RANK[tier] > CLEARANCE_RANK[activeTaintedTier])) {
      activeTaintedTier = tier;
    }
  };
  const sanitized: CanonicalMessage[] = params.messages.map((msg) => {
    const blocks: ContentBlock[] = msg.blocks.map((block) => {
      if (block.type === 'tool_call') {
        const directExceeded = detectExceedingClearanceTier(
          JSON.stringify(block.args), allowedSet, params.docClearances, params.lineageClearances
        );
        const turnExceeded = directExceeded ?? redactedRunTurnIndices.get(msg.turnIndex) ?? activeTaintedTier;
        if (turnExceeded) {
          escalateTaint(turnExceeded);
          return {
            type: 'tool_call',
            callId: block.callId,
            toolName: block.toolName,
            args: {
              _redacted: `[REDACTED: Tool arguments referencing "${turnExceeded}" clearance data withheld for active model "${params.activeModelId}".]`
            }
          };
        }
        return cloneCanonicalBlock(block);
      }

      if (block.type === 'tool_result') {
        const exceeded =
          detectExceedingClearanceTier(
            block.content, allowedSet, params.docClearances, params.lineageClearances
          ) ??
          redactedRunTurnIndices.get(msg.turnIndex) ??
          activeTaintedTier;
        if (exceeded) {
          escalateTaint(exceeded);
          recordBlockedArtifact(block, exceeded);
          return {
            type: 'tool_result',
            callId: block.callId,
            toolName: block.toolName,
            isError: block.isError,
            content: `[REDACTED: Historical ${block.toolName} output requires "${exceeded}" clearance, which exceeds active model "${params.activeModelId}" max data clearance (${allowedLabel}).]`
          };
        }
        return cloneCanonicalBlock(block);
      }

      if (block.type === 'text') {
        const directExceeded = detectExceedingClearanceTier(
          block.text, allowedSet, params.docClearances, params.lineageClearances
        );
        const turnExceeded =
          directExceeded ??
          (msg.role === 'assistant'
            ? (redactedRunTurnIndices.get(msg.turnIndex) ?? activeTaintedTier)
            : undefined);
        if (turnExceeded) {
          escalateTaint(turnExceeded);
          return {
            type: 'text',
            text: `[REDACTED: Historical content/citation referencing "${turnExceeded}" clearance data withheld for active model "${params.activeModelId}" (max clearance: ${allowedLabel}).]`
          };
        }
        return cloneCanonicalBlock(block);
      }

      if (block.type === 'thinking') {
        const directExceeded = detectExceedingClearanceTier(
          block.thinking, allowedSet, params.docClearances, params.lineageClearances
        );
        const turnExceeded =
          directExceeded ?? redactedRunTurnIndices.get(msg.turnIndex) ?? activeTaintedTier;
        if (turnExceeded) {
          escalateTaint(turnExceeded);
          return {
            type: 'thinking',
            thinking: `[REDACTED: Historical reasoning referencing "${turnExceeded}" clearance data withheld.]`
          };
        }
        return cloneCanonicalBlock(block);
      }

      return cloneCanonicalBlock(block);
    });

    return { ...msg, blocks };
  });

  return { messages: sanitized, blockedArtifactIds };
}

export function mergeClearanceTier(
  target: Map<string, AccessClearanceTier>,
  key: string,
  tier: AccessClearanceTier
): void {
  const prev = target.get(key);
  if (!prev || CLEARANCE_RANK[tier] > CLEARANCE_RANK[prev]) {
    target.set(key, tier);
  }
}

export function recordObservedDocClearance(
  session: AgentSessionState,
  docId: string,
  lineageId: string,
  tier: AccessClearanceTier
): void {
  mergeClearanceTier(session.observedDocClearance, docId, tier);
  mergeClearanceTier(session.observedLineageClearance, lineageId, tier);
}

export async function refreshKnownDocClearances(
  knowledge: TemporalKnowledgeEngine | undefined,
  projectId: string,
  session: AgentSessionState
): Promise<void> {
  if (!knowledge?.listCollections || !knowledge?.listDocuments) {
    return;
  }
  try {
    const collections = await knowledge.listCollections({ projectId });
    for (const col of collections) {
      const docs = await knowledge.listDocuments(col.collectionId);
      for (const doc of docs) {
        recordObservedDocClearance(session, doc.docId, doc.lineageId, doc.accessTier);
      }
    }
  } catch {
    // Best-effort KB catalog scan for clearance enforcement
  }
}

export function createClearanceTrackingKnowledgeView(
  inner: TemporalKnowledgeEngine,
  session: AgentSessionState,
  allowedTiers: readonly AccessClearanceTier[]
): TemporalKnowledgeEngine {
  const highestSessionTier: AccessClearanceTier =
    maxClearanceRank(allowedTiers) >= CLEARANCE_RANK.confidential
      ? 'confidential'
      : maxClearanceRank(allowedTiers) >= CLEARANCE_RANK.internal
        ? 'internal'
        : 'public';

  return {
    search: async (queryParams) => {
      const hits = await inner.search(queryParams);
      for (const hit of hits) {
        const docId = hit.citation.docId;
        const lineageId = hit.citation.lineageId;
        if (!session.observedDocClearance.has(docId)) {
          let resolvedTier: AccessClearanceTier | undefined;
          try {
            const lineageDocs = await inner.getLineageHistory(
              lineageId,
              [...queryParams.allowedTiers],
              queryParams.projectId
            );
            resolvedTier = lineageDocs.find((d) => d.docId === docId)?.accessTier;
          } catch {
            resolvedTier = undefined;
          }
          recordObservedDocClearance(session, docId, lineageId, resolvedTier ?? highestSessionTier);
        }
      }
      return hits;
    },
    getLineageHistory: async (lineageId, tiers, projId) => {
      const docs = await inner.getLineageHistory(lineageId, tiers, projId);
      for (const doc of docs) {
        recordObservedDocClearance(session, doc.docId, doc.lineageId, doc.accessTier);
      }
      return docs;
    },
    ...(inner.readSection
      ? {
          readSection: async (docId, sectionId, opts) => {
            const sec = await inner.readSection!(docId, sectionId, opts);
            if (sec && !session.observedDocClearance.has(sec.docId)) {
              recordObservedDocClearance(session, sec.docId, sec.lineageId, highestSessionTier);
            }
            return sec;
          }
        }
      : {}),
    ...(inner.buildCatalogMap ? { buildCatalogMap: inner.buildCatalogMap.bind(inner) } : {}),
    ...(inner.compareVersions ? { compareVersions: inner.compareVersions.bind(inner) } : {}),
    ...(inner.listCollections ? { listCollections: inner.listCollections.bind(inner) } : {}),
    ...(inner.listDocuments ? { listDocuments: inner.listDocuments.bind(inner) } : {}),
    ...(inner.deleteDocument ? { deleteDocument: inner.deleteDocument.bind(inner) } : {}),
    ...(inner.deleteCollection ? { deleteCollection: inner.deleteCollection.bind(inner) } : {})
  };
}
