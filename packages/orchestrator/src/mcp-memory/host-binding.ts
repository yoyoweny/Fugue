import {
  resolveAllowedClearanceTiers,
  type AccessClearanceTier,
  type AcpAgentCapabilities,
  type AcpMcpServerSpec,
  type AgentEngineType,
  type AnchoredStateCard,
  type CanonicalMessage,
  type ModelTrustDomain
} from '@fugue/protocol';
import type { PeerToolsHostBridge } from '../peer-tools.js';
import { sessionHasExceedingClearanceTaint } from '../session/clearance-anchors.js';
import {
  mergeClearanceTier,
  sanitizeMessagesForModelClearance
} from '../session/clearance-guard.js';
import type { SessionHostState } from '../session/host-state.js';
import { cloneCanonicalMessages } from '../session/message-helpers.js';
import { resolveEffectiveWorkspaceRoot } from '../session/session-state.js';
import { createMcpPeerHostDeps } from './peer-tool-handlers.js';
import type { McpMemoryHttpHandlerDeps } from './protocol-handler.js';
import { buildMemoryMcpServerSpec, resolveDefaultMcpBridgeScriptPath } from './server-spec.js';
import { sanitizeStateCardForClearance } from './session-extractors.js';
import type { McpMemoryTokenScope } from './token-registry.js';

export interface McpMemoryEndpointConfig {
  readonly getUrl: () => string | undefined;
  readonly bridgeScriptPath?: string;
}

export interface AcpMemoryMountPlan {
  readonly canMount: boolean;
  readonly canMountMemory?: boolean;
  readonly canMountPeer?: boolean;
  readonly resolveMcpServers?: (capabilities?: AcpAgentCapabilities) => AcpMcpServerSpec[];
  readonly onMcpMountFailed?: () => void;
}

/**
 * P0-2: Resolves least-privilege clearance tiers for an agent's MCP memory session:
 * - Explicit `agentClearanceOverrides` > `projectClearanceOverrides` take precedence.
 * - Otherwise resolves the active model's trust domain (guarding `agentModelOverrides` by
 *   matching `agent.modelId`) and caps external bridged engines (`engineType !== 'native'`)
 *   at `resolveAllowedClearanceTiers('external_bridge')` (`['public', 'internal']`).
 */
function resolveLowestTrustDomainForModelId(
  state: SessionHostState,
  modelId: string
): ModelTrustDomain {
  const candidates = [
    ...(state.externalModelRegistry?.listById?.(modelId) ?? []),
    ...(state.modelRegistry.get(modelId) ? [state.modelRegistry.get(modelId)!] : []),
    ...(state.externalModelRegistry?.get(modelId) ? [state.externalModelRegistry.get(modelId)!] : [])
  ];
  if (candidates.length === 0) return 'public_cloud';
  let lowest: ModelTrustDomain = 'private_local';
  for (const profile of candidates) {
    const td = profile.trustDomain ?? 'public_cloud';
    if (td === 'public_cloud' || td === 'external_bridge') {
      return td;
    }
    if (td === 'enterprise_lan') {
      lowest = 'enterprise_lan';
    }
  }
  return lowest;
}

export function resolveAgentMemoryClearanceTiers(
  state: SessionHostState,
  projectId: string,
  agentId: string,
  engineType: AgentEngineType
): AccessClearanceTier[] {
  const agentOverride = state.agentClearanceOverrides.get(agentId);
  if (agentOverride) {
    return [...agentOverride];
  }
  const projectOverride = state.projectClearanceOverrides.get(projectId);
  if (projectOverride) {
    return [...projectOverride];
  }
  const agent = state.orchestrator.store.getAgent(agentId);
  const modelId = agent?.modelId ?? engineType;
  const candidateAgentModel = state.agentModelOverrides.get(agentId);
  const matchedAgentModel =
    candidateAgentModel && (!agent || candidateAgentModel.id === agent.modelId)
      ? candidateAgentModel
      : undefined;
  const effectiveTrustDomain = matchedAgentModel
    ? (matchedAgentModel.trustDomain ?? 'public_cloud')
    : resolveLowestTrustDomainForModelId(state, modelId);
  const profileTiers = resolveAllowedClearanceTiers(effectiveTrustDomain);
  if (engineType !== 'native') {
    const bridgeCap = new Set<AccessClearanceTier>(resolveAllowedClearanceTiers('external_bridge'));
    return profileTiers.filter((t) => bridgeCap.has(t));
  }
  return profileTiers;
}

/**
 * P1-4: Sanitizes cross-engine handoff messages and StateCard against the target engine's
 * effective clearance tiers (including monotonic observed & KB clearances) BEFORE injecting
 * into an outbound ACP `session/prompt`.
 */
export async function sanitizeHandoffInputsForEngine(
  state: SessionHostState,
  params: {
    projectId: string;
    agentId: string;
    engineType: AgentEngineType;
    workspaceRoot: string;
    messages: readonly CanonicalMessage[];
    stateCard?: AnchoredStateCard;
  }
): Promise<{ messages: CanonicalMessage[]; stateCard?: AnchoredStateCard }> {
  const allowedTiers = resolveAgentMemoryClearanceTiers(
    state,
    params.projectId,
    params.agentId,
    params.engineType
  );
  const session = state.sessions.get(params.agentId);
  const docClearances = new Map<string, AccessClearanceTier>(session?.observedDocClearance ?? []);
  const lineageClearances = new Map<string, AccessClearanceTier>(
    session?.observedLineageClearance ?? []
  );
  if (state.knowledge?.listCollections && state.knowledge?.listDocuments) {
    try {
      const collections = await state.knowledge.listCollections({ projectId: params.projectId });
      for (const col of collections) {
        const docs = await state.knowledge.listDocuments(col.collectionId);
        for (const doc of docs) {
          mergeClearanceTier(docClearances, doc.docId, doc.accessTier);
          mergeClearanceTier(lineageClearances, doc.lineageId, doc.accessTier);
        }
      }
    } catch {
      // Best-effort KB clearance scan.
    }
  }
  const sanitized = sanitizeMessagesForModelClearance({
    messages: params.messages, allowedTiers, activeModelId: params.engineType, docClearances, lineageClearances
  });
  const hasTaint =
    sessionHasExceedingClearanceTaint({ messages: params.messages, allowedTiers, docClearances, lineageClearances }) ||
    Boolean(session && sessionHasExceedingClearanceTaint({ messages: session.messages, allowedTiers, docClearances, lineageClearances }));
  const safeCard = params.stateCard && !hasTaint
    ? sanitizeStateCardForClearance(params.stateCard, params.workspaceRoot, allowedTiers, docClearances, lineageClearances)
    : undefined;
  return { messages: sanitized.messages, ...(safeCard !== undefined ? { stateCard: safeCard } : {}) };
}

export function sanitizeHandoffFallback(params: {
  engineType: AgentEngineType; workspaceRoot: string; messages: readonly CanonicalMessage[];
  stateCard?: AnchoredStateCard; docClearances: ReadonlyMap<string, AccessClearanceTier>;
  lineageClearances: ReadonlyMap<string, AccessClearanceTier>;
}): { messages: CanonicalMessage[]; stateCard?: AnchoredStateCard } {
  const tiers = resolveAllowedClearanceTiers('external_bridge');
  const safeMsgs = sanitizeMessagesForModelClearance({
    messages: params.messages, allowedTiers: tiers, activeModelId: params.engineType,
    docClearances: params.docClearances, lineageClearances: params.lineageClearances
  }).messages;
  const hasTaint = sessionHasExceedingClearanceTaint({
    messages: params.messages, allowedTiers: tiers,
    docClearances: params.docClearances, lineageClearances: params.lineageClearances
  });
  const safeCard = params.stateCard && !hasTaint
    ? sanitizeStateCardForClearance(params.stateCard, params.workspaceRoot, tiers, params.docClearances, params.lineageClearances)
    : undefined;
  return { messages: safeMsgs, ...(safeCard !== undefined ? { stateCard: safeCard } : {}) };
}

function invalidateAgentEngineHandles(state: SessionHostState, agentId: string): void {
  try {
    state.orchestrator.store.invalidateEngineHandlesAfterTurn(agentId, 0, state.nowFn());
  } catch { /* deleted */ }
}

async function evictAgentFromPoolAndBridges(state: SessionHostState, agentId: string): Promise<void> {
  await Promise.all([
    state.acpProcessPool.evict(agentId).catch(() => undefined),
    state.bridgeRegistry.evictAgentSessions(agentId).catch(() => undefined)
  ]);
}

export async function revokeAndEvictForShareMemoryDisabled(state: SessionHostState): Promise<void> {
  state.mcpMemoryTokens.revokeAll();
  const agentIds = new Set<string>(state.sessions.keys());
  for (const project of state.orchestrator.store.listProjects()) {
    for (const agent of state.orchestrator.store.listProjectAgents(project.projectId)) {
      agentIds.add(agent.agentId);
    }
  }
  await Promise.all([
    state.acpProcessPool.evictAll().catch(() => undefined),
    ...[...agentIds].map((id) => state.bridgeRegistry.evictAgentSessions(id).catch(() => undefined))
  ]);
}

export async function revokeAndEvictForProject(state: SessionHostState, projectId: string): Promise<void> {
  state.mcpMemoryTokens.revokeForProject(projectId);
  const agentIds = new Set(state.orchestrator.store.listProjectAgents(projectId).map((a) => a.agentId));
  if (agentIds.size === 0) return;
  for (const id of agentIds) invalidateAgentEngineHandles(state, id);
  await Promise.all([...agentIds].map((id) => evictAgentFromPoolAndBridges(state, id)));
}

export async function revokeAndEvictOnAgentModelChange(
  state: SessionHostState, agentId: string, prevModelId: string, nextModelId: string
): Promise<void> {
  if (prevModelId === nextModelId) return;
  // Only revoke & evict when model trust domain changes; same-domain ACP switches use warm `session/set_model`.
  if (resolveLowestTrustDomainForModelId(state, prevModelId) === resolveLowestTrustDomainForModelId(state, nextModelId)) return;
  state.mcpMemoryTokens.revokeForAgent(agentId);
  invalidateAgentEngineHandles(state, agentId);
  await evictAgentFromPoolAndBridges(state, agentId);
}

export async function revokeAndEvictForModel(state: SessionHostState, modelId: string): Promise<void> {
  const trimmed = modelId.trim();
  if (!trimmed) return;
  const affectedAgentIds = new Set<string>();
  for (const project of state.orchestrator.store.listProjects()) {
    for (const agent of state.orchestrator.store.listProjectAgents(project.projectId)) {
      const override = state.agentModelOverrides.get(agent.agentId);
      if (agent.modelId === trimmed || override?.id === trimmed) affectedAgentIds.add(agent.agentId);
    }
  }
  for (const agentId of affectedAgentIds) {
    state.mcpMemoryTokens.revokeForAgent(agentId);
    invalidateAgentEngineHandles(state, agentId);
  }
  if (affectedAgentIds.size > 0) {
    await Promise.all([...affectedAgentIds].map((id) => evictAgentFromPoolAndBridges(state, id)));
  }
}

export function createMcpMemoryHostContext(
  state: SessionHostState,
  serverVersion?: string,
  peerBridge?: PeerToolsHostBridge
): McpMemoryHttpHandlerDeps {
  return {
    tokenRegistry: state.mcpMemoryTokens,
    ...(serverVersion !== undefined ? { serverVersion } : {}),
    toolDeps: {
      orchestrator: state.orchestrator,
      ...(state.knowledge !== undefined ? { knowledge: state.knowledge } : {}),
      ...(state.kernelOptions?.artifactDir !== undefined
        ? { artifactDir: state.kernelOptions.artifactDir }
        : {}),
      getAgentMessages: (agentId) => {
        const session = state.sessions.get(agentId);
        if (session) return cloneCanonicalMessages(session.messages);
        return cloneCanonicalMessages(state.orchestrator.store.listAgentMessages(agentId));
      },
      loadStateCard: (projectId, agentId) =>
        state.anchors.loadStateCard?.(projectId, agentId) ?? Promise.resolve(undefined),
      resolveEffectiveClearanceTiers: (projectId, agentId, engineType) =>
        resolveAgentMemoryClearanceTiers(state, projectId, agentId, engineType),
      getObservedClearances: (agentId) => {
        const session = state.sessions.get(agentId);
        return {
          docClearances: session?.observedDocClearance ?? new Map(),
          lineageClearances: session?.observedLineageClearance ?? new Map()
        };
      },
      isCrossEngineMemoryAllowed: () =>
        state.getGeneralPreferences?.().shareCrossEngineMemory !== false,
      ...(peerBridge !== undefined ? { peer: createMcpPeerHostDeps(state, peerBridge) } : {})
    },
    validateLiveScope: (scope: McpMemoryTokenScope): boolean => {
      if (state.closed) return false;
      const prefs = state.getGeneralPreferences?.();
      const shareMemoryAllowed = prefs?.shareCrossEngineMemory !== false;
      const peerCollabAllowed = prefs?.allowPeerAgentCollaboration !== false;
      if (scope.memoryAllowed !== false && !shareMemoryAllowed) {
        return false;
      }
      if (!shareMemoryAllowed && !peerCollabAllowed) {
        return false;
      }
      const agent = state.orchestrator.store.getAgent(scope.agentId);
      if (!agent || agent.projectId !== scope.projectId) {
        return false;
      }
      const project = state.orchestrator.store.getProject(scope.projectId);
      if (!project) {
        return false;
      }
      if (resolveEffectiveWorkspaceRoot(project, agent) !== scope.workspaceRoot) {
        return false;
      }
      // P1-1: Immediately reject if live clearance was downgraded below minted token scope.
      const liveSet = new Set<AccessClearanceTier>(
        resolveAgentMemoryClearanceTiers(state, scope.projectId, scope.agentId, scope.engineType)
      );
      for (const tier of scope.allowedClearanceTiers) {
        if (!liveSet.has(tier)) {
          return false;
        }
      }
      return true;
    }
  };
}

export async function planAcpMemoryMcpMount(
  state: SessionHostState,
  params: {
    projectId: string;
    agentId: string;
    engineType: AgentEngineType;
    workspaceRoot: string;
    shareCrossEngineMemory: boolean;
    resolveBridgeScriptPath?: (explicitPath?: string) => string | undefined;
  }
): Promise<AcpMemoryMountPlan> {
  const endpointUrl = state.mcpMemoryEndpoint?.getUrl()?.trim();
  const resolveBridge = params.resolveBridgeScriptPath ?? resolveDefaultMcpBridgeScriptPath;
  const bridgeScriptPath = resolveBridge(
    state.mcpMemoryEndpoint?.bridgeScriptPath ?? state.mcpMemoryBridgeScriptPath
  );
  const allowPeerCollab = state.getGeneralPreferences?.().allowPeerAgentCollaboration !== false;
  const existingEntry =
    params.engineType !== 'native'
      ? state.acpProcessPool.getEntry(params.agentId, params.engineType)
      : undefined;
  const storedHandle =
    params.engineType !== 'native'
      ? state.orchestrator?.store?.getEngineHandle?.(params.agentId, params.engineType)
      : undefined;
  const knownCaps = existingEntry?.initializeResult.agentCapabilities ?? storedHandle?.capabilities;
  const knownSupportsHttp = knownCaps?.mcpCapabilities?.http === true;
  const knownExplicitlyNoHttp = knownCaps !== undefined && !knownSupportsHttp;
  const transportAvailable = Boolean(bridgeScriptPath) || knownSupportsHttp || !knownExplicitlyNoHttp;
  const canMountMemory = Boolean(endpointUrl) && params.shareCrossEngineMemory && transportAvailable;
  const canMountPeer = Boolean(endpointUrl) && allowPeerCollab && transportAvailable;
  const canMount = canMountMemory || canMountPeer;

  if (!canMount) {
    state.mcpMemoryTokens.revokeForAgent(params.agentId, params.engineType);
  }

  if (params.engineType !== 'native' && existingEntry) {
    const existingSupportsHttp =
      existingEntry.initializeResult.agentCapabilities?.mcpCapabilities?.http === true;
    const expectedForExisting = canMount && (existingSupportsHttp || Boolean(bridgeScriptPath));
    if (
      existingEntry.memoryMcpMounted !== undefined &&
      existingEntry.memoryMcpMounted !== expectedForExisting
    ) {
      await state.acpProcessPool.evict(params.agentId, params.engineType).catch(() => undefined);
    } else if (expectedForExisting && existingEntry.memoryMcpMounted === true) {
      const stillValid = state.mcpMemoryTokens.touchForAgentEngine(
        params.agentId,
        params.engineType
      );
      if (!stillValid) {
        await state.acpProcessPool.evict(params.agentId, params.engineType).catch(() => undefined);
      }
    }
  }

  if (!canMount || !endpointUrl) {
    return {
      canMount: false,
      canMountMemory: false,
      canMountPeer: false,
      resolveMcpServers: () => []
    };
  }

  return {
    canMount: true,
    canMountMemory,
    canMountPeer,
    onMcpMountFailed: () => {
      state.mcpMemoryTokens.revokeForAgent(params.agentId, params.engineType);
    },
    resolveMcpServers: (capabilities?: AcpAgentCapabilities): AcpMcpServerSpec[] => {
      if (state.closed) return [];
      const liveUrl = state.mcpMemoryEndpoint?.getUrl()?.trim();
      const livePrefs = state.getGeneralPreferences?.();
      const liveShareMemory = livePrefs?.shareCrossEngineMemory !== false;
      const liveAllowPeer = livePrefs?.allowPeerAgentCollaboration !== false;
      if (!liveUrl || (!liveShareMemory && !liveAllowPeer)) {
        return [];
      }
      if (params.engineType !== 'native') {
        const activeEntry = state.acpProcessPool.getEntry(params.agentId, params.engineType);
        if (!activeEntry || activeEntry.transport.isExited()) {
          return [];
        }
      }
      const supportsHttp = capabilities?.mcpCapabilities?.http === true;
      if (!supportsHttp && !bridgeScriptPath) {
        return [];
      }
      const allowedClearanceTiers = resolveAgentMemoryClearanceTiers(
        state,
        params.projectId,
        params.agentId,
        params.engineType
      );
      const issued = state.mcpMemoryTokens.issue({
        projectId: params.projectId,
        agentId: params.agentId,
        allowedClearanceTiers,
        workspaceRoot: params.workspaceRoot,
        engineType: params.engineType,
        memoryAllowed: liveShareMemory,
        replaceForAgentEngine: true
      });
      const spec = buildMemoryMcpServerSpec({
        endpointUrl: liveUrl,
        token: issued.token,
        ...(capabilities !== undefined ? { capabilities } : {}),
        ...(bridgeScriptPath !== undefined ? { daemonScriptPath: bridgeScriptPath } : {})
      });
      if (!spec) {
        state.mcpMemoryTokens.revokeToken(issued.token);
        return [];
      }
      return [spec];
    }
  };
}
