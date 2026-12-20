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
  const profile =
    state.agentModelOverrides.get(agentId) ??
    state.modelRegistry.get(modelId) ??
    state.externalModelRegistry?.get(modelId);
  return resolveAllowedClearanceTiers(profile?.trustDomain ?? 'public_cloud');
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
      const currentWorkspace = resolveEffectiveWorkspaceRoot(project, agent);
      return currentWorkspace === scope.workspaceRoot;
    }
  };
}

/**
 * Plans `fugue-session-memory` MCP mounting for an ACP turn.
 * - When `shareCrossEngineMemory === false`, immediately revokes any active tokens for
 *   `(agentId, engineType)` and returns `{ canMount: false }` so `mcpServers: []`.
 * - When enabled and the loopback daemon HTTP endpoint is live, returns a lazy resolver that
 *   mints a scoped least-privilege per-session token ONLY when `session/new` or `session/load`
 *   actually mounts the MCP server (choosing HTTP when `mcpCapabilities.http === true`, else
 *   Electron-safe stdio shim).
 */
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

  // If a warm pooled ACP process has a mismatched memory-MCP mount state (e.g. user toggled
  // shareCrossEngineMemory mid-session), evict it so the next turn mounts the exact expected set.
  if (params.engineType !== 'native') {
    const existingEntry = state.acpProcessPool.getEntry(params.agentId, params.engineType);
    if (existingEntry && existingEntry.memoryMcpMounted !== undefined && existingEntry.memoryMcpMounted !== canMount) {
      await state.acpProcessPool.evict(params.agentId, params.engineType).catch(() => undefined);
    } else if (canMount && existingEntry) {
      state.mcpMemoryTokens.touchForAgentEngine(params.agentId, params.engineType);
    }
  }

  if (!canMount || !endpointUrl) {
    return { canMount: false };
  }

  return {
    canMount: true,
    resolveMcpServers: (capabilities?: AcpAgentCapabilities): AcpMcpServerSpec[] => {
      const liveUrl = state.mcpMemoryEndpoint?.getUrl()?.trim();
      if (!liveUrl || state.getGeneralPreferences?.().shareCrossEngineMemory === false) {
        return [];
      }
      // Pre-check transport viability BEFORE minting a token so failed stdio path lookup leaves zero orphan tokens.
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
