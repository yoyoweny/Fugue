import { rm } from 'node:fs/promises';
import type { AcpProcessPool } from '@fugue/bridges';
import { SessionProjectionCache } from '@fugue/core';
import type {
  AccessClearanceTier,
  AgentInstanceSummary,
  CanonicalMessage,
  ContentBlock,
  ExecutionPermissionMode,
  ExecutionPermissionPolicy,
  ModelProfile,
  ProjectWorkspace,
  ReasoningEffortLevel,
  Tier0AnchorStore
} from '@fugue/protocol';
import {
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  normalizeExecutionPermissionMode
} from '@fugue/protocol';
import type { InteractionRegistry } from '../interaction-registry.js';
import {
  CrossProjectIsolationError,
  OrchestratorNotFoundError,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import { healInterruptedToolCalls, type LiveAcpHandleOverlay } from '../store.js';
import type { SwarmEngine } from '../swarm-engine.js';
import type { SessionBridgeRegistry } from './bridge-registry.js';
import { withStateCardLock } from './deterministic-state-card.js';
import { cloneCanonicalMessages } from './message-helpers.js';
import type { AgentSessionState, BridgedAgentEngineType } from './types.js';

export function resolveEffectiveWorkspaceRoot(
  project: ProjectWorkspace,
  agent: AgentInstanceSummary
): string {
  return agent.isolationMode === 'git_worktree' && agent.worktreePath
    ? agent.worktreePath
    : project.workspaceRoot;
}

export function assertAgentInProject(
  orchestrator: LocalWorkspaceOrchestrator,
  projectId: string,
  agentId: string
): { project: ProjectWorkspace; agent: AgentInstanceSummary } {
  const project = orchestrator.store.getProject(projectId);
  if (!project) {
    throw new OrchestratorNotFoundError(`Project not found: ${projectId}`);
  }
  const agent = orchestrator.store.getAgent(agentId);
  if (!agent) {
    throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
  }
  if (agent.projectId !== project.projectId) {
    throw new CrossProjectIsolationError(
      `Cross-project isolation violation: agent "${agentId}" belongs to project "${agent.projectId}", not "${project.projectId}".`
    );
  }
  return { project, agent };
}

export function getOrCreateAgentSession(
  orchestrator: LocalWorkspaceOrchestrator,
  sessions: Map<string, AgentSessionState>,
  agentId: string
): AgentSessionState {
  let session = sessions.get(agentId);
  if (session) {
    return session;
  }

  let hydratedMessages = orchestrator.store.listAgentMessages(agentId);
  if (hydratedMessages.length > 0) {
    const repaired = healInterruptedToolCalls(hydratedMessages);
    if (repaired.repairedCount > 0) {
      hydratedMessages = repaired.messages;
      const existingAgent = orchestrator.store.getAgent(agentId);
      if (existingAgent) {
        try {
          orchestrator.store.replaceAgentMessages({
            projectId: existingAgent.projectId,
            agentId,
            messages: hydratedMessages
          });
        } catch {
          // Best-effort self-healing persistence during hydration
        }
      }
    }
  } else {
    // Legacy pre-v0.2.7 continuity: recover user-led canonical turns if present in event_log.
    const agent = orchestrator.store.getAgent(agentId);
    if (agent) {
      const history = orchestrator.store.getAgentHistory(agent.projectId, agentId);
      const chatOnly = history.messages.filter(
        (item) =>
          (item.kind ?? 'chat') === 'chat' &&
          (item.role === 'user' || item.role === 'assistant')
      );
      const firstUserIndex = chatOnly.some((item) => item.role === 'assistant')
        ? chatOnly.findIndex((item) => item.role === 'user')
        : -1;
      if (firstUserIndex >= 0) {
        hydratedMessages = chatOnly.slice(firstUserIndex).flatMap((item): CanonicalMessage[] => {
          const blocks: ContentBlock[] = [];
          if (item.role === 'assistant' && item.thinking) {
            blocks.push({ type: 'thinking', thinking: item.thinking });
          }
          if (item.text.length > 0) {
            blocks.push({ type: 'text', text: item.text });
          }
          if (blocks.length === 0) {
            return [];
          }
          return [
            {
              id: item.id,
              role: item.role as 'user' | 'assistant',
              turnIndex: item.turn,
              blocks,
              createdAt: item.createdAt
            }
          ];
        });
      }
    }
  }

  // Always hydrate persisted session allow rules (including dir_scope:<canonicalDir> grants).
  const savedAllowRules = orchestrator.store.getAgentSessionAllowRules(agentId);
  session = {
    messages: cloneCanonicalMessages(hydratedMessages),
    fileHashTracker: new Map<string, string>(),
    inbox: [],
    sessionAllowRules: new Set<string>(savedAllowRules),
    peerAccessGrants: new Set<string>(),
    observedDocClearance: new Map<string, AccessClearanceTier>(),
    observedLineageClearance: new Map<string, AccessClearanceTier>(),
    liveAcpMetaByEngine: new Map(),
    projectionCache: new SessionProjectionCache(),
    isolatedProjectionCache: new SessionProjectionCache(),
    pendingRemoteSyncMessages: []
  };
  sessions.set(agentId, session);
  return session;
}

export function persistAgentSessionAllowRules(
  orchestrator: LocalWorkspaceOrchestrator,
  agentId: string,
  session: AgentSessionState
): void {
  try {
    orchestrator.store.saveAgentSessionAllowRules(agentId, session.sessionAllowRules);
  } catch {
    // Best-effort persistence if agent was concurrently deleted.
  }
}

export function resolveCallerEffectivePermissionMode(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  sessions: ReadonlyMap<string, AgentSessionState>;
  agentId: string;
  getPermissionPolicy?: () => ExecutionPermissionPolicy;
}): ExecutionPermissionMode {
  const session = params.sessions.get(params.agentId);
  if (session?.activeRun?.permissionMode) {
    return session.activeRun.permissionMode;
  }
  const agent = params.orchestrator.store.getAgent(params.agentId);
  const agentMode = normalizeExecutionPermissionMode(agent?.permissionMode);
  if (agentMode) {
    return agentMode;
  }
  const globalPolicy = params.getPermissionPolicy?.();
  if (globalPolicy) {
    return globalPolicy.mode;
  }
  return DEFAULT_EXECUTION_PERMISSION_POLICY.mode;
}

export function resolveLiveAcpHandleOverlay(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  sessions: ReadonlyMap<string, AgentSessionState>;
  bridgeRegistry: SessionBridgeRegistry;
  acpProcessPool: AcpProcessPool;
  agentId: string;
}): LiveAcpHandleOverlay | undefined {
  const agent = params.orchestrator.store.getAgent(params.agentId);
  if (!agent || agent.engineType === 'native') {
    return undefined;
  }
  const project = params.orchestrator.store.getProject(agent.projectId);
  const effectiveCwd = project ? resolveEffectiveWorkspaceRoot(project, agent) : undefined;
  const bridge = params.bridgeRegistry.get(agent.engineType);
  const warm = Boolean(
    bridge?.hasWarmSession?.(agent.agentId, effectiveCwd) ||
      params.acpProcessPool.hasWarm(agent.agentId, agent.engineType, effectiveCwd)
  );
  const liveMeta = params.sessions.get(agent.agentId)?.liveAcpMetaByEngine.get(agent.engineType);
  const availableModels = liveMeta?.availableModels ?? bridge?.getDiscoveredMetadata?.()?.models;
  return {
    warm,
    ...(availableModels !== undefined ? { availableModels } : {}),
    ...(liveMeta?.lastHandoffMode !== undefined
      ? { lastHandoffMode: liveMeta.lastHandoffMode }
      : {})
  };
}

export async function cleanupAgentSessionState(params: {
  agentId: string;
  orchestrator: LocalWorkspaceOrchestrator;
  sessions: Map<string, AgentSessionState>;
  interactions: InteractionRegistry;
  pendingDirectoryScopes: Map<string, string>;
  swarmEngine?: SwarmEngine;
  peerDispatchQueues: Map<string, Promise<unknown>>;
  agentModelOverrides: Map<string, ModelProfile>;
  agentClearanceOverrides: Map<string, AccessClearanceTier[]>;
  agentReasoningEfforts: Map<string, ReasoningEffortLevel>;
  activePeerDepthByAgent: Map<string, number>;
  anchors: Tier0AnchorStore;
  revokeMcpMemoryTokens?: (agentId: string) => void;
  evictBridgeSessions?: (agentId: string, engineType?: BridgedAgentEngineType) => Promise<void>;
}): Promise<void> {
  const trimmed = params.agentId.trim();
  if (!trimmed) {
    return;
  }

  // P2-3: Immediately revoke MCP memory tokens BEFORE awaiting activeRun teardown.
  params.revokeMcpMemoryTokens?.(trimmed);

  const agent = params.orchestrator.store.getAgent(trimmed);
  const session = params.sessions.get(trimmed);
  const activeRun = session?.activeRun;

  if (activeRun) {
    activeRun.controller.abort(new Error('Agent session deleted'));
  }

  params.interactions.cancelForAgent(trimmed);
  for (const key of params.pendingDirectoryScopes.keys()) {
    if (key.includes(`\0${trimmed}\0`)) {
      params.pendingDirectoryScopes.delete(key);
    }
  }

  params.swarmEngine?.cleanupAgent(trimmed);

  if (activeRun) {
    await activeRun.promise.catch(() => {});
  }

  await params.evictBridgeSessions?.(trimmed).catch(() => {});

  session?.sessionAllowRules.clear();
  session?.peerAccessGrants.clear();
  session?.liveAcpMetaByEngine.clear();
  params.sessions.delete(trimmed);
  params.peerDispatchQueues.delete(trimmed);
  params.agentModelOverrides.delete(trimmed);
  params.agentClearanceOverrides.delete(trimmed);
  params.agentReasoningEfforts.delete(trimmed);
  params.activePeerDepthByAgent.delete(trimmed);

  const projectId = agent?.projectId ?? activeRun?.projectId;
  if (projectId) {
    await withStateCardLock(projectId, trimmed, async () => {
      await params.anchors.clearCollabGroupSnapshot?.(projectId, trimmed).catch(() => {});
      const anchorExt = params.anchors as Tier0AnchorStore & {
        clearGoalAnchor?(projectId: string, sessionId: string): Promise<void>;
        clearStateCard?(projectId: string, sessionId: string): Promise<void>;
        getGoalAnchorPath?(projectId: string, sessionId: string): string;
        getStateCardPath?(projectId: string, sessionId: string): string;
      };
      if (anchorExt.clearGoalAnchor) {
        await anchorExt.clearGoalAnchor(projectId, trimmed).catch(() => {});
      } else if (anchorExt.getGoalAnchorPath) {
        await rm(anchorExt.getGoalAnchorPath(projectId, trimmed), { force: true }).catch(() => {});
      }
      if (anchorExt.clearStateCard) {
        await anchorExt.clearStateCard(projectId, trimmed).catch(() => {});
      } else if (anchorExt.getStateCardPath) {
        await rm(anchorExt.getStateCardPath(projectId, trimmed), { force: true }).catch(() => {});
      }
    });
  }
}
