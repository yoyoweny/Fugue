import { randomUUID } from 'node:crypto';
import {
  isValidAgentEngineType,
  normalizeExecutionPermissionMode,
  normalizeReasoningEffort,
  type AgentEngineType,
  type AgentInstanceSummary,
  type AgentLifecycleState,
  type AgentUpdateConfigRpcParams,
  type ExecutionPermissionMode,
  type ReasoningEffortLevel,
  type WorkspaceIsolationMode
} from '@fugue/protocol';
import type { InterruptedAgentClaim } from '../store.js';
import type { ProjectAgentDeps } from './project-service.js';
import {
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type CreateAgentParams
} from './types.js';

export {
  deleteWorkspaceProject,
  ensureGeneralWorkspaceProject,
  inspectWorkspaceProjectGit,
  listWorkspaceProjects,
  registerWorkspaceProject,
  renameWorkspaceProject
} from './project-service.js';

const VALID_ISOLATION_MODES = new Set<WorkspaceIsolationMode>(['shared_tree', 'git_worktree']);

export function createWorkspaceAgent(
  deps: ProjectAgentDeps,
  params: CreateAgentParams
): AgentInstanceSummary {
  const project = deps.store.getProject(params.projectId);
  if (!project) {
    throw new OrchestratorNotFoundError(`Project not found: ${params.projectId}`);
  }

  const displayName = params.displayName.trim();
  if (!displayName) {
    throw new OrchestratorValidationError('Agent displayName must be non-empty.');
  }
  const modelId = params.modelId.trim();
  if (!modelId) {
    throw new OrchestratorValidationError('Agent modelId must be non-empty.');
  }

  let reasoningEffort: ReasoningEffortLevel | undefined;
  if (params.reasoningEffort !== undefined) {
    const normalized = normalizeReasoningEffort(params.reasoningEffort);
    if (!normalized) {
      throw new OrchestratorValidationError(
        `Unsupported reasoningEffort: ${String(params.reasoningEffort)}`
      );
    }
    reasoningEffort = normalized;
  }

  let permissionMode: ExecutionPermissionMode | undefined;
  if (params.permissionMode !== undefined) {
    const normalized = normalizeExecutionPermissionMode(params.permissionMode);
    if (!normalized) {
      throw new OrchestratorValidationError(
        `Unsupported permissionMode: ${String(params.permissionMode)}`
      );
    }
    permissionMode = normalized;
  }

  const resolvedEngineType: AgentEngineType = params.engineType ?? 'native';
  if (!isValidAgentEngineType(resolvedEngineType)) {
    throw new OrchestratorValidationError(
      `Unsupported agent engineType: ${String(params.engineType)}`
    );
  }

  const normalizedProviderId =
    resolvedEngineType === 'native' ? params.providerId?.trim().toLowerCase() || undefined : undefined;
  const agent: AgentInstanceSummary = {
    agentId: params.agentId?.trim() || `agent_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    projectId: project.projectId,
    displayName,
    engineType: resolvedEngineType,
    modelId,
    ...(normalizedProviderId !== undefined ? { providerId: normalizedProviderId } : {}),
    isolationMode: params.isolationMode ?? 'shared_tree',
    lifecycleState: params.lifecycleState ?? 'WAITING',
    createdAt: deps.nowFn()
  };
  if (params.baseBranch !== undefined && params.baseBranch.trim().length > 0) {
    agent.baseBranch = params.baseBranch.trim();
  }
  if (params.worktreePath !== undefined) {
    agent.worktreePath = params.worktreePath;
  }
  if (params.worktreeBranch !== undefined) {
    agent.worktreeBranch = params.worktreeBranch;
  }
  if (reasoningEffort !== undefined) {
    agent.reasoningEffort = reasoningEffort;
  }
  if (permissionMode !== undefined) {
    agent.permissionMode = permissionMode;
  }

  return deps.store.insertAgent(agent);
}

export function listWorkspaceProjectAgents(
  deps: ProjectAgentDeps,
  projectId: string
): AgentInstanceSummary[] {
  const project = deps.store.getProject(projectId);
  if (!project) {
    throw new OrchestratorNotFoundError(`Project not found: ${projectId}`);
  }
  return deps.store.listProjectAgents(projectId);
}

export function updateWorkspaceAgentLifecycleState(
  deps: ProjectAgentDeps,
  agentId: string,
  lifecycleState: AgentLifecycleState
): AgentInstanceSummary {
  const updated = deps.store.updateAgentLifecycleState(agentId, lifecycleState);
  if (!updated) {
    throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
  }
  return updated;
}

export function updateWorkspaceAgentWorktree(
  deps: ProjectAgentDeps,
  agentId: string,
  params: {
    isolationMode: WorkspaceIsolationMode;
    worktreePath?: string | null;
    worktreeBranch?: string | null;
  }
): AgentInstanceSummary {
  const updated = deps.store.updateAgentWorktree(agentId, params);
  if (!updated) {
    throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
  }
  return updated;
}

export function updateWorkspaceAgentConfig(
  deps: ProjectAgentDeps,
  params: AgentUpdateConfigRpcParams
): AgentInstanceSummary {
  const agentId = params.agentId.trim();
  if (!agentId) {
    throw new OrchestratorValidationError('agentId must be non-empty.');
  }

  const existing = deps.store.getAgent(agentId);
  if (!existing) {
    throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
  }

  let displayName: string | undefined;
  if (params.displayName !== undefined) {
    const trimmed = params.displayName.trim();
    if (!trimmed) {
      throw new OrchestratorValidationError('Agent displayName must be non-empty.');
    }
    displayName = trimmed;
  }

  let engineType: AgentEngineType | undefined;
  if (params.engineType !== undefined) {
    if (!isValidAgentEngineType(params.engineType)) {
      throw new OrchestratorValidationError(
        `Unsupported agent engineType: ${String(params.engineType)}`
      );
    }
    engineType = params.engineType;
  }

  let modelId: string | undefined;
  if (params.modelId !== undefined) {
    const trimmed = params.modelId.trim();
    if (!trimmed) {
      throw new OrchestratorValidationError('Agent modelId must be non-empty.');
    }
    modelId = trimmed;
  }

  const providerId =
    params.providerId !== undefined ? params.providerId.trim().toLowerCase() || undefined : undefined;
  let isolationMode: WorkspaceIsolationMode | undefined;
  if (params.isolationMode !== undefined) {
    if (!VALID_ISOLATION_MODES.has(params.isolationMode)) {
      throw new OrchestratorValidationError(
        `Unsupported isolationMode: ${String(params.isolationMode)}`
      );
    }
    isolationMode = params.isolationMode;
  }

  let reasoningEffort: ReasoningEffortLevel | undefined;
  if (params.reasoningEffort !== undefined) {
    const normalized = normalizeReasoningEffort(params.reasoningEffort);
    if (!normalized) {
      throw new OrchestratorValidationError(
        `Unsupported reasoningEffort: ${String(params.reasoningEffort)}`
      );
    }
    reasoningEffort = normalized;
  }

  let permissionMode: ExecutionPermissionMode | undefined;
  if (params.permissionMode !== undefined) {
    const normalized = normalizeExecutionPermissionMode(params.permissionMode);
    if (!normalized) {
      throw new OrchestratorValidationError(
        `Unsupported permissionMode: ${String(params.permissionMode)}`
      );
    }
    permissionMode = normalized;
  }

  let archived: boolean | undefined;
  if (params.archived !== undefined) {
    if (typeof params.archived !== 'boolean') {
      throw new OrchestratorValidationError('Agent archived flag must be a boolean.');
    }
    archived = params.archived;
  }

  const updated = deps.store.updateAgentConfig(
    {
      agentId,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(engineType !== undefined ? { engineType } : {}),
      ...(modelId !== undefined ? { modelId } : {}),
      ...(providerId !== undefined ? { providerId } : {}),
      ...(isolationMode !== undefined ? { isolationMode } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(permissionMode !== undefined ? { permissionMode } : {}),
      ...(archived !== undefined ? { archived } : {})
    },
    deps.nowFn()
  );
  if (!updated) {
    throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
  }
  return updated;
}

export function deleteWorkspaceAgent(deps: ProjectAgentDeps, agentId: string): boolean {
  const trimmed = agentId.trim();
  if (!trimmed) {
    return false;
  }
  return deps.store.deleteAgent(trimmed);
}

export function resetStaleWorkspaceAgents(deps: ProjectAgentDeps): number {
  return deps.store.resetStaleAgentStates();
}

export function claimInterruptedWorkspaceAgents(deps: ProjectAgentDeps): InterruptedAgentClaim[] {
  return deps.store.claimInterruptedAgents();
}
