import {
  resolveAllowedClearanceTiers,
  type AccessClearanceTier,
  type AcpAgentCapabilities,
  type AcpMcpServerSpec,
  type AgentEngineType
} from '@fugue/protocol';
import type { SessionHostState } from '../session/host-state.js';
import { cloneCanonicalMessages } from '../session/message-helpers.js';
import { resolveEffectiveWorkspaceRoot } from '../session/session-state.js';
import type { McpMemoryHttpHandlerDeps } from './protocol-handler.js';
import { buildMemoryMcpServerSpec, resolveDefaultMcpBridgeScriptPath } from './server-spec.js';
import type { McpMemoryTokenScope } from './token-registry.js';

export interface McpMemoryEndpointConfig {
  readonly getUrl: () => string | undefined;
  readonly bridgeScriptPath?: string;
}

export interface AcpMemoryMountPlan {
  readonly canMount: boolean;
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
  const profile =
    matchedAgentModel ??
    state.modelRegistry.get(modelId) ??
    state.externalModelRegistry?.get(modelId);
  const profileTiers = resolveAllowedClearanceTiers(profile?.trustDomain ?? 'public_cloud');
  if (engineType !== 'native') {
    const bridgeCap = new Set<AccessClearanceTier>(resolveAllowedClearanceTiers('external_bridge'));
    return profileTiers.filter((t) => bridgeCap.has(t));
  }
  return profileTiers;
}

export async function revokeAndEvictForShareMemoryDisabled(state: SessionHostState): Promise<void> {
  state.mcpMemoryTokens.revokeAll();
  await state.acpProcessPool
    .evictWhere((entry) => entry.memoryMcpMounted === true)
    .catch(() => undefined);
}

export async function revokeAndEvictForProject(
  state: SessionHostState,
  projectId: string
): Promise<void> {
  state.mcpMemoryTokens.revokeForProject(projectId);
  const agentIds = new Set(
    state.orchestrator.store.listProjectAgents(projectId).map((a) => a.agentId)
  );
  if (agentIds.size === 0) return;
  await state.acpProcessPool
    .evictWhere((entry) => agentIds.has(entry.agentId))
    .catch(() => undefined);
}

export async function revokeAndEvictOnAgentModelChange(
  state: SessionHostState,
  agentId: string,
  prevModelId: string,
  nextModelId: string
): Promise<void> {
  if (prevModelId === nextModelId) return;
  const lookupTrust = (modelId: string) =>
    (state.modelRegistry.get(modelId) ?? state.externalModelRegistry?.get(modelId))?.trustDomain ??
    'public_cloud';
  // Only revoke & evict when model trust domain changes; same-domain ACP switches use warm `session/set_model`.
  if (lookupTrust(prevModelId) === lookupTrust(nextModelId)) return;
  state.mcpMemoryTokens.revokeForAgent(agentId);
  await state.acpProcessPool.evict(agentId).catch(() => undefined);
}

export async function revokeAndEvictForModel(
  state: SessionHostState,
  modelId: string
): Promise<void> {
  const trimmed = modelId.trim();
  if (!trimmed) return;
  const affectedAgentIds = new Set<string>();
  for (const project of state.orchestrator.store.listProjects()) {
    for (const agent of state.orchestrator.store.listProjectAgents(project.projectId)) {
      const override = state.agentModelOverrides.get(agent.agentId);
      if (agent.modelId === trimmed || override?.id === trimmed) {
        affectedAgentIds.add(agent.agentId);
      }
    }
  }
  for (const agentId of affectedAgentIds) {
    state.mcpMemoryTokens.revokeForAgent(agentId);
  }
  if (affectedAgentIds.size > 0) {
    await state.acpProcessPool
      .evictWhere((entry) => affectedAgentIds.has(entry.agentId))
      .catch(() => undefined);
  }
}

export function createMcpMemoryHostContext(
  state: SessionHostState,
  serverVersion?: string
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
      }
    },
    validateLiveScope: (scope: McpMemoryTokenScope): boolean => {
      if (state.closed) return false;
      if (state.getGeneralPreferences?.().shareCrossEngineMemory === false) {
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
  }
): Promise<AcpMemoryMountPlan> {
  const endpointUrl = state.mcpMemoryEndpoint?.getUrl()?.trim();
  const bridgeScriptPath = resolveDefaultMcpBridgeScriptPath(
    state.mcpMemoryEndpoint?.bridgeScriptPath ?? state.mcpMemoryBridgeScriptPath
  );
  const canMount = params.shareCrossEngineMemory && Boolean(endpointUrl);

  if (!params.shareCrossEngineMemory) {
    state.mcpMemoryTokens.revokeForAgent(params.agentId, params.engineType);
  }

  if (params.engineType !== 'native') {
    const existingEntry = state.acpProcessPool.getEntry(params.agentId, params.engineType);
    if (existingEntry) {
      // P1-5: Avoid thrashing non-HTTP warm entries when bridgeScriptPath is absent.
      const existingSupportsHttp =
        existingEntry.initializeResult.agentCapabilities?.mcpCapabilities?.http === true;
      const expectedForExisting = canMount && (existingSupportsHttp || Boolean(bridgeScriptPath));
      if (
        existingEntry.memoryMcpMounted !== undefined &&
        existingEntry.memoryMcpMounted !== expectedForExisting
      ) {
        await state.acpProcessPool.evict(params.agentId, params.engineType).catch(() => undefined);
      } else if (expectedForExisting && existingEntry.memoryMcpMounted === true) {
        // P1-1: If the warm entry's token expired or was revoked, evict so next turn re-mounts fresh.
        const stillValid = state.mcpMemoryTokens.touchForAgentEngine(
          params.agentId,
          params.engineType
        );
        if (!stillValid) {
          await state.acpProcessPool.evict(params.agentId, params.engineType).catch(() => undefined);
        }
      }
    }
  }

  if (!canMount || !endpointUrl) {
    return { canMount: false };
  }

  return {
    canMount: true,
    onMcpMountFailed: () => {
      state.mcpMemoryTokens.revokeForAgent(params.agentId, params.engineType);
    },
    resolveMcpServers: (capabilities?: AcpAgentCapabilities): AcpMcpServerSpec[] => {
      if (state.closed) return [];
      const liveUrl = state.mcpMemoryEndpoint?.getUrl()?.trim();
      if (!liveUrl || state.getGeneralPreferences?.().shareCrossEngineMemory === false) {
        return [];
      }
      // P1-1: Never mint a token if the pool entry was concurrently evicted or already exited.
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
