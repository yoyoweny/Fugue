import path from 'node:path';
import {
  MAX_STATE_CARD_UTF8_BYTES,
  scrubPersonalPathsInText,
  serializeStateCardJson
} from '@fugue/client-core';
import type { TemporalKnowledgeEngine } from '@fugue/knowledge';
import type {
  AccessClearanceTier,
  AgentEngineType,
  AnchoredStateCard,
  CanonicalMessage
} from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import { sessionHasExceedingClearanceTaint } from '../session/clearance-anchors.js';
import {
  detectExceedingClearanceTier,
  mergeClearanceTier,
  sanitizeMessagesForModelClearance
} from '../session/clearance-guard.js';
import {
  clipMcpOutput,
  collectSessionArtifactWhitelist,
  extractEngineSwitchHistory,
  extractWorkspaceChanges,
  formatCanonicalTurnMessage,
  MCP_MEMORY_MAX_OUTPUT_CHARS,
  normalizeEngineLabel,
  readWhitelistedArtifact,
  resolveAllowedArtifactEntries,
  sanitizeAgentPlanForMcp,
  sanitizeStateCardForClearance
} from './session-extractors.js';
import {
  executeMcpPeerTool,
  resolveActiveMcpMemoryToolDefinitions,
  type McpPeerActiveRunContext,
  type McpPeerToolDeps
} from './peer-tool-handlers.js';
import { MCP_PEER_TOOL_NAMES } from './peer-tool-schemas.js';
import type { McpMemoryTokenScope } from './token-registry.js';
import {
  MCP_MEMORY_SERVER_NAME,
  MCP_MEMORY_TOOL_DEFINITIONS,
  type McpToolDefinition
} from './tool-schemas.js';

export {
  MCP_MEMORY_SERVER_NAME,
  MCP_MEMORY_TOOL_DEFINITIONS,
  resolveActiveMcpMemoryToolDefinitions,
  type McpPeerActiveRunContext,
  type McpPeerToolDeps,
  type McpToolDefinition
};

const MAX_READ_TURNS_SPAN = 100;
const SAFE_ARTIFACT_ID_RE = /^[a-zA-Z0-9._-]+$/;

export interface McpMemoryToolDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly knowledge?: TemporalKnowledgeEngine;
  readonly artifactDir?: string;
  readonly getAgentMessages: (agentId: string) => CanonicalMessage[];
  readonly loadStateCard: (
    projectId: string,
    agentId: string
  ) => Promise<AnchoredStateCard | undefined>;
  readonly resolveEffectiveClearanceTiers?: (
    projectId: string,
    agentId: string,
    engineType: AgentEngineType
  ) => readonly AccessClearanceTier[];
  readonly getObservedClearances?: (agentId: string) => {
    docClearances: ReadonlyMap<string, AccessClearanceTier>;
    lineageClearances: ReadonlyMap<string, AccessClearanceTier>;
  };
  readonly isCrossEngineMemoryAllowed?: () => boolean;
  readonly peer?: McpPeerToolDeps;
}

export interface McpToolExecutionResult {
  readonly text: string;
  readonly isError?: boolean;
}

async function buildMergedClearanceMaps(
  deps: McpMemoryToolDeps,
  scope: McpMemoryTokenScope
): Promise<{
  docClearances: Map<string, AccessClearanceTier>;
  lineageClearances: Map<string, AccessClearanceTier>;
}> {
  const observed = deps.getObservedClearances?.(scope.agentId);
  const docClearances = new Map<string, AccessClearanceTier>(observed?.docClearances ?? []);
  const lineageClearances = new Map<string, AccessClearanceTier>(observed?.lineageClearances ?? []);

  if (deps.knowledge?.listCollections && deps.knowledge?.listDocuments) {
    try {
      const collections = await deps.knowledge.listCollections({ projectId: scope.projectId });
      for (const col of collections) {
        const docs = await deps.knowledge.listDocuments(col.collectionId);
        for (const doc of docs) {
          mergeClearanceTier(docClearances, doc.docId, doc.accessTier);
          mergeClearanceTier(lineageClearances, doc.lineageId, doc.accessTier);
        }
      }
    } catch {
      // Best-effort KB clearance scan.
    }
  }
  return { docClearances, lineageClearances };
}

function intersectClearanceTiers(
  tokenTiers: readonly AccessClearanceTier[],
  liveTiers?: readonly AccessClearanceTier[]
): AccessClearanceTier[] {
  if (!liveTiers) return [...tokenTiers];
  const liveSet = new Set<AccessClearanceTier>(liveTiers);
  return tokenTiers.filter((t) => liveSet.has(t));
}

async function loadScopedSessionData(deps: McpMemoryToolDeps, scope: McpMemoryTokenScope) {
  const rawMessages = deps.getAgentMessages(scope.agentId);
  const liveTiers = deps.resolveEffectiveClearanceTiers?.(
    scope.projectId,
    scope.agentId,
    scope.engineType
  );
  const allowedTiers = intersectClearanceTiers(scope.allowedClearanceTiers, liveTiers);
  const { docClearances, lineageClearances } = await buildMergedClearanceMaps(deps, scope);
  const sanitized = sanitizeMessagesForModelClearance({
    messages: rawMessages,
    allowedTiers,
    activeModelId: scope.engineType,
    docClearances,
    lineageClearances
  });
  // P0-1: Collect trusted artifact whitelist ONLY from sanitized tool_result blocks (never user/assistant text).
  const artifactWhitelist = collectSessionArtifactWhitelist(sanitized.messages);
  const hasTaint = sessionHasExceedingClearanceTaint({
    messages: rawMessages, allowedTiers, docClearances, lineageClearances
  });
  return {
    sanitizedMessages: sanitized.messages,
    blockedArtifactIds: sanitized.blockedArtifactIds,
    artifactWhitelist,
    allowedTiers,
    docClearances,
    lineageClearances,
    hasTaint
  };
}

export async function executeMcpMemoryTool(
  deps: McpMemoryToolDeps,
  scope: McpMemoryTokenScope,
  toolName: string,
  rawArgs: Record<string, unknown>
): Promise<McpToolExecutionResult> {
  if (MCP_PEER_TOOL_NAMES.has(toolName)) {
    return executeMcpPeerTool({
      deps,
      scope,
      toolName,
      rawArgs,
      loadClearanceContext: async () => {
        const liveTiers = deps.resolveEffectiveClearanceTiers?.(
          scope.projectId,
          scope.agentId,
          scope.engineType
        );
        const allowedTiers = intersectClearanceTiers(scope.allowedClearanceTiers, liveTiers);
        const { docClearances, lineageClearances } = await buildMergedClearanceMaps(deps, scope);
        return { allowedTiers, docClearances, lineageClearances };
      }
    });
  }

  if (toolName === 'fugue_get_session_brief') {
    const ctx = await loadScopedSessionData(deps, scope);
    const rawCard = ctx.hasTaint ? undefined : await deps.loadStateCard(scope.projectId, scope.agentId).catch(() => undefined);
    const serializedCard = rawCard
      ? serializeStateCardJson(
          sanitizeStateCardForClearance(rawCard, scope.workspaceRoot, ctx.allowedTiers, ctx.docClearances, ctx.lineageClearances),
          { workspaceRoot: scope.workspaceRoot, maxBytes: MAX_STATE_CARD_UTF8_BYTES }
        )
      : undefined;
    const rawPlan = ctx.hasTaint ? undefined : deps.orchestrator.store.getAgentPlan(scope.agentId);
    const activePlan = sanitizeAgentPlanForMcp(rawPlan, scope.workspaceRoot, ctx.allowedTiers, ctx.docClearances, ctx.lineageClearances);
    const engineSwitchHistory = extractEngineSwitchHistory(
      ctx.sanitizedMessages,
      serializedCard?.card
    ).slice(-50);
    const latestTurn = ctx.sanitizedMessages.reduce((m, msg) => Math.max(m, msg.turnIndex), 0);
    const payload = {
      projectId: scope.projectId,
      agentId: scope.agentId,
      totalMessages: ctx.sanitizedMessages.length,
      latestTurn,
      stateCard: serializedCard?.card ?? null,
      stateCardByteLength: serializedCard?.byteLength ?? 0,
      activePlan,
      engineSwitchHistory
    };
    return { text: JSON.stringify(payload, null, 2) };
  }

  if (toolName === 'fugue_search_history') {
    const query = typeof rawArgs['query'] === 'string' ? rawArgs['query'].trim() : '';
    if (!query) {
      return { isError: true, text: 'Invalid arguments: "query" must be a non-empty string.' };
    }
    const rawFilter = rawArgs['engineFilter'];
    if (rawFilter !== undefined && typeof rawFilter !== 'string') {
      return { isError: true, text: 'Invalid arguments: "engineFilter" must be a string.' };
    }
    const engineFilter =
      typeof rawFilter === 'string' && rawFilter.trim().length > 0
        ? normalizeEngineLabel(rawFilter)
        : undefined;
    const rawLimit = rawArgs['limit'];
    if (
      rawLimit !== undefined &&
      (typeof rawLimit !== 'number' || !Number.isFinite(rawLimit) || !Number.isInteger(rawLimit))
    ) {
      return { isError: true, text: 'Invalid arguments: "limit" must be a finite integer.' };
    }
    const limit = typeof rawLimit === 'number' ? Math.min(20, Math.max(1, rawLimit)) : 6;

    const ctx = await loadScopedSessionData(deps, scope);
    let candidates = ctx.sanitizedMessages;
    if (engineFilter !== undefined) {
      const matchingTurns = new Set<number>();
      for (const msg of candidates) {
        if (msg.originEngineType && normalizeEngineLabel(msg.originEngineType) === engineFilter) {
          matchingTurns.add(msg.turnIndex);
        }
      }
      candidates = candidates.filter(
        (msg) =>
          matchingTurns.has(msg.turnIndex) &&
          (msg.role === 'user' ||
            (msg.role === 'tool' &&
              (msg.originEngineType === undefined ||
                normalizeEngineLabel(msg.originEngineType) === engineFilter)) ||
            normalizeEngineLabel(msg.originEngineType) === engineFilter)
      );
    }

    const lowerQuery = query.toLowerCase();
    const keywords = lowerQuery.split(/\s+/).filter(Boolean);
    const scored: Array<{ msg: CanonicalMessage; score: number }> = [];
    for (const msg of candidates) {
      const formatted = formatCanonicalTurnMessage(msg, scope.workspaceRoot, 4_000).toLowerCase();
      let score = 0;
      if (formatted.includes(lowerQuery)) score += 10;
      for (const kw of keywords) {
        if (formatted.includes(kw)) score += 2;
      }
      if (score > 0) scored.push({ msg, score });
    }
    if (scored.length === 0) {
      return {
        text: engineFilter
          ? `No turns matched query "${query}" for engineFilter "${engineFilter}".`
          : `No turns in the session ledger matched query "${query}".`
      };
    }

    scored.sort((a, b) => b.score - a.score || b.msg.turnIndex - a.msg.turnIndex);
    const selected = scored
      .slice(0, limit)
      .map((item) => item.msg)
      .sort((a, b) => a.turnIndex - b.turnIndex || a.createdAt - b.createdAt);

    const header = `Matched ${selected.length} message(s) for query "${query}" (${ctx.sanitizedMessages.length} total messages):\n\n`;
    const chunks: string[] = [];
    let usedChars = header.length;
    for (const msg of selected) {
      const block = formatCanonicalTurnMessage(msg, scope.workspaceRoot, 1_800);
      if (usedChars + block.length + 7 > MCP_MEMORY_MAX_OUTPUT_CHARS && chunks.length > 0) break;
      chunks.push(block);
      usedChars += block.length + 7;
    }
    return { text: clipMcpOutput(`${header}${chunks.join('\n\n---\n\n')}`) };
  }

  if (toolName === 'fugue_read_turns') {
    const startTurn = rawArgs['startTurn'];
    const endTurn = rawArgs['endTurn'];
    if (
      typeof startTurn !== 'number' || !Number.isFinite(startTurn) || !Number.isInteger(startTurn) || startTurn < 1 ||
      typeof endTurn !== 'number' || !Number.isFinite(endTurn) || !Number.isInteger(endTurn) || endTurn < startTurn ||
      endTurn - startTurn > MAX_READ_TURNS_SPAN
    ) {
      return { isError: true, text: `Invalid turn range: startTurn and endTurn must be finite integers >= 1 with startTurn <= endTurn and span <= ${MAX_READ_TURNS_SPAN}.` };
    }

    const ctx = await loadScopedSessionData(deps, scope);
    const matched = ctx.sanitizedMessages
      .filter((msg) => msg.turnIndex >= startTurn && msg.turnIndex <= endTurn)
      .sort((a, b) => a.turnIndex - b.turnIndex || a.createdAt - b.createdAt);
    if (matched.length === 0) {
      return { text: `No canonical messages found in turn range [${startTurn}, ${endTurn}].` };
    }

    const header = `Turns [${startTurn}..${endTurn}] (${matched.length} message(s)):\n\n`;
    const chunks: string[] = [];
    let usedChars = header.length;
    for (const msg of matched) {
      const block = formatCanonicalTurnMessage(msg, scope.workspaceRoot, 2_000);
      if (usedChars + block.length + 7 > MCP_MEMORY_MAX_OUTPUT_CHARS && chunks.length > 0) break;
      chunks.push(block);
      usedChars += block.length + 7;
    }
    return { text: clipMcpOutput(`${header}${chunks.join('\n\n---\n\n')}`) };
  }

  if (toolName === 'fugue_read_artifact') {
    const rawId = typeof rawArgs['artifactId'] === 'string' ? rawArgs['artifactId'].trim() : '';
    if (!rawId || rawId.includes('..') || !SAFE_ARTIFACT_ID_RE.test(rawId)) {
      return { isError: true, text: 'Invalid arguments: "artifactId" must be a safe non-empty identifier.' };
    }
    const stem = rawId.replace(/\.(txt|log)$/i, '');
    const ctx = await loadScopedSessionData(deps, scope);

    const blockedTier = ctx.blockedArtifactIds.get(rawId) ?? ctx.blockedArtifactIds.get(stem);
    if (blockedTier) {
      return {
        isError: true,
        text: `[REDACTED: Archived artifact "${rawId}" requires "${blockedTier}" clearance, exceeding this session's allowed clearance (${ctx.allowedTiers.join(', ') || 'none'}).]`
      };
    }

    const allowedEntries = resolveAllowedArtifactEntries(ctx.artifactWhitelist, rawId);
    if (allowedEntries.length === 0) {
      return { isError: true, text: `Archived artifact "${rawId}" is not referenced by this session.` };
    }
    const exactBlockedTier = allowedEntries.map((e) => ctx.blockedArtifactIds.get(e.exactName)).find(Boolean);
    if (exactBlockedTier) {
      return {
        isError: true,
        text: `[REDACTED: Archived artifact "${rawId}" requires "${exactBlockedTier}" clearance, exceeding this session's allowed clearance (${ctx.allowedTiers.join(', ') || 'none'}).]`
      };
    }

    const dirs: string[] = [path.join(scope.workspaceRoot, '.trace', 'artifacts')];
    if (deps.artifactDir) dirs.unshift(deps.artifactDir);
    // P0-1 / P2-5: Read strictly from the exact pinned directory & filename in this session's whitelist.
    const artifact = readWhitelistedArtifact(allowedEntries, dirs);
    if (!artifact) {
      return { isError: true, text: `Archived artifact "${rawId}" was not found (it may have been evicted by the bounded LRU cache).` };
    }

    const contentBlockedTier = detectExceedingClearanceTier(
      artifact.content,
      new Set<AccessClearanceTier>(ctx.allowedTiers),
      ctx.docClearances,
      ctx.lineageClearances
    );
    if (contentBlockedTier) {
      return {
        isError: true,
        text: `[REDACTED: Archived artifact "${rawId}" requires "${contentBlockedTier}" clearance, exceeding this session's allowed clearance (${ctx.allowedTiers.join(', ') || 'none'}).]`
      };
    }

    const scrubbed = scrubPersonalPathsInText(artifact.content, scope.workspaceRoot);
    return { text: clipMcpOutput(`[Artifact ${rawId}]\n${scrubbed}`) };
  }

  if (toolName === 'fugue_list_workspace_changes') {
    const ctx = await loadScopedSessionData(deps, scope);
    const rawCard = ctx.hasTaint ? undefined : await deps.loadStateCard(scope.projectId, scope.agentId).catch(() => undefined);
    const safeCard = rawCard
      ? sanitizeStateCardForClearance(rawCard, scope.workspaceRoot, ctx.allowedTiers, ctx.docClearances, ctx.lineageClearances)
      : undefined;
    const allChanges = extractWorkspaceChanges(ctx.sanitizedMessages, scope.workspaceRoot, safeCard);
    const boundedChanges = [];
    let truncated = false;
    for (const change of allChanges) {
      const candidate = JSON.stringify(
        {
          totalFiles: allChanges.length,
          returnedFiles: boundedChanges.length + 1,
          truncated: boundedChanges.length + 1 < allChanges.length,
          changes: [...boundedChanges, change]
        },
        null,
        2
      );
      if (candidate.length > MCP_MEMORY_MAX_OUTPUT_CHARS) {
        truncated = true;
        break;
      }
      boundedChanges.push(change);
    }
    return {
      text: JSON.stringify(
        {
          totalFiles: allChanges.length,
          ...(truncated ? { returnedFiles: boundedChanges.length, truncated: true } : {}),
          changes: boundedChanges
        },
        null,
        2
      )
    };
  }

  return { isError: true, text: `Unknown MCP memory tool: "${toolName}".` };
}
