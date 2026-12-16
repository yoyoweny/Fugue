import { randomUUID } from 'node:crypto';
import type {
  AgentDeleteRpcResult,
  AgentEngineType,
  AgentForkRpcParams,
  AgentInspectDeleteSafetyRpcResult,
  AgentInstanceSummary,
  AgentLifecycleState,
  ProjectDeleteRpcResult,
  ProjectInspectDeleteSafetyRpcResult,
  ProjectInspectGitRpcResult,
  ProjectRenameRpcResult,
  WorkspaceIsolationMode
} from '@fugue/protocol';
import type { ModelRegistry } from '@fugue/providers';
import type { GatewaySessionController, RpcMethodHandler } from '../gateway.js';
import {
  CrossProjectIsolationError,
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type CreateAgentParams,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import { GitWorktreeManager, inspectGitRepository } from '../worktree-manager.js';
import {
  readRpcOptionalBoolean,
  readRpcOptionalPermissionMode,
  readRpcOptionalReasoningEffort,
  readRpcOptionalString,
  readRpcOptionalWorktreeDeleteAction,
  readRpcRequiredString,
  VALID_AGENT_ENGINE_TYPES,
  VALID_ISOLATION_MODES
} from './rpc-utils.js';

export interface ProjectRpcRegistrationContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  orchestrator: LocalWorkspaceOrchestrator;
  worktreeManager: GitWorktreeManager;
  sessionHost?: GatewaySessionController;
  providerVault?: LocalProviderVault;
  runtimeSettings?: RuntimeSettingsStore;
  modelRegistry?: ModelRegistry;
  generalWorkspaceRoot?: string;
}

function summarizeWorktreeUnsafety(safety: AgentInspectDeleteSafetyRpcResult): string {
  const parts: string[] = [];
  if (safety.uninspectable) {
    parts.push('worktree directory or Git metadata could not be inspected safely');
  }
  if (safety.dirtyFiles.length > 0) {
    const preview = safety.dirtyFiles.slice(0, 5).join(', ');
    const extra = safety.dirtyFiles.length > 5 ? ` (+${safety.dirtyFiles.length - 5} more)` : '';
    parts.push(`${safety.dirtyFiles.length} modified/staged file(s): ${preview}${extra}`);
  }
  if (safety.untrackedFiles.length > 0) {
    const preview = safety.untrackedFiles.slice(0, 5).join(', ');
    const extra =
      safety.untrackedFiles.length > 5 ? ` (+${safety.untrackedFiles.length - 5} more)` : '';
    parts.push(`${safety.untrackedFiles.length} untracked file(s): ${preview}${extra}`);
  }
  if (safety.unmergedCommitCount > 0) {
    parts.push(`${safety.unmergedCommitCount} unmerged commit(s)`);
  }
  return parts.length > 0 ? parts.join('; ') : 'uncommitted or unmerged local changes detected';
}

export async function inspectAgentWorktreeDeleteSafety(
  orchestrator: LocalWorkspaceOrchestrator,
  worktreeManager: GitWorktreeManager,
  agent: AgentInstanceSummary
): Promise<AgentInspectDeleteSafetyRpcResult> {
  if (!agent.worktreePath || agent.worktreePath.trim().length === 0) {
    return {
      agentId: agent.agentId,
      hasWorktree: false,
      safeToDelete: true,
      dirtyFiles: [],
      untrackedFiles: [],
      unmergedCommitCount: 0
    };
  }

  const project = orchestrator.store.getProject(agent.projectId);
  if (!project) {
    return {
      agentId: agent.agentId,
      hasWorktree: true,
      safeToDelete: false,
      dirtyFiles: [],
      untrackedFiles: [],
      unmergedCommitCount: 0,
      uninspectable: true,
      worktreePath: agent.worktreePath,
      ...(agent.worktreeBranch ? { branchName: agent.worktreeBranch } : {})
    };
  }

  const safety = await worktreeManager.inspectWorktreeSafety({
    workspaceRoot: project.workspaceRoot,
    worktreePath: agent.worktreePath,
    ...(agent.worktreeBranch ? { branchName: agent.worktreeBranch } : {}),
    ...(agent.baseBranch ? { baseRef: agent.baseBranch } : {})
  });

  const safeToDelete =
    !safety.hasUncommittedChanges &&
    safety.trackedDirtyFiles.length === 0 &&
    safety.untrackedFiles.length === 0 &&
    safety.unmergedCommitCount === 0 &&
    !safety.uninspectable;

  return {
    agentId: agent.agentId,
    hasWorktree: true,
    safeToDelete,
    dirtyFiles: [...safety.trackedDirtyFiles],
    untrackedFiles: [...safety.untrackedFiles],
    unmergedCommitCount: safety.unmergedCommitCount,
    ...(safety.uninspectable ? { uninspectable: true } : {}),
    worktreePath: agent.worktreePath,
    ...(agent.worktreeBranch ? { branchName: agent.worktreeBranch } : {})
  };
}

export function registerProjectAndAgentRpcMethods(ctx: ProjectRpcRegistrationContext): void {
  ctx.registerMethod('project.register', async (params) => {
    const name = String(params.name ?? '');
    const workspaceRoot = String(params.workspaceRoot ?? '');
    if (workspaceRoot) ctx.providerVault?.assertOutsideWorkspace(workspaceRoot);
    return ctx.orchestrator.registerProject(name, workspaceRoot);
  });

  ctx.registerMethod('project.list', async () => ctx.orchestrator.listProjects());

  ctx.registerMethod('project.rename', (params): ProjectRenameRpcResult => {
    const projectId = readRpcRequiredString(params, 'projectId');
    const name = readRpcRequiredString(params, 'name');
    return ctx.orchestrator.renameProject(projectId, name);
  });

  ctx.registerMethod(
    'project.inspectDeleteSafety',
    async (params): Promise<ProjectInspectDeleteSafetyRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      if (projectId.trim() === GENERAL_WORKSPACE_PROJECT_ID) {
        throw new OrchestratorValidationError('Cannot delete the built-in general workspace.');
      }
      const project = ctx.orchestrator.store.getProject(projectId);
      if (!project) {
        return {
          projectId,
          safeToDelete: true,
          unsafeAgents: []
        };
      }
      const agents = ctx.orchestrator.store.listProjectAgents(project.projectId);
      const unsafeAgents: AgentInspectDeleteSafetyRpcResult[] = [];
      for (const agent of agents) {
        if (!agent.worktreePath) {
          continue;
        }
        const check = await inspectAgentWorktreeDeleteSafety(
          ctx.orchestrator,
          ctx.worktreeManager,
          agent
        );
        if (!check.safeToDelete) {
          unsafeAgents.push(check);
        }
      }
      return {
        projectId,
        safeToDelete: unsafeAgents.length === 0,
        unsafeAgents
      };
    }
  );

  ctx.registerMethod('project.delete', async (params): Promise<ProjectDeleteRpcResult> => {
    const projectId = readRpcRequiredString(params, 'projectId');
    if (projectId.trim() === GENERAL_WORKSPACE_PROJECT_ID) {
      throw new OrchestratorValidationError('Cannot delete the built-in general workspace.');
    }
    // P0-01: Default to 'keep' for dirty worktrees when unregistering a project so local
    // uncommitted/untracked/unmerged work is never silently wiped unless 'discard' is explicit.
    const requestedAction = readRpcOptionalWorktreeDeleteAction(params);
    const project = ctx.orchestrator.store.getProject(projectId);
    if (project) {
      const agents = ctx.orchestrator.store.listProjectAgents(project.projectId);
      const safetyByAgent = new Map<string, AgentInspectDeleteSafetyRpcResult>();
      const unsafeAgents: AgentInspectDeleteSafetyRpcResult[] = [];

      if (requestedAction !== 'discard') {
        for (const agent of agents) {
          if (!agent.worktreePath) {
            continue;
          }
          const safety = await inspectAgentWorktreeDeleteSafety(
            ctx.orchestrator,
            ctx.worktreeManager,
            agent
          );
          safetyByAgent.set(agent.agentId, safety);
          if (!safety.safeToDelete) {
            unsafeAgents.push(safety);
          }
        }
      }

      if (requestedAction === 'prompt' && unsafeAgents.length > 0) {
        const payload: ProjectInspectDeleteSafetyRpcResult = {
          projectId,
          safeToDelete: false,
          unsafeAgents
        };
        const summary = unsafeAgents
          .map((item) => `${item.agentId} (${summarizeWorktreeUnsafety(item)})`)
          .join(' | ');
        throw new OrchestratorValidationError(
          `WORKTREE_DIRTY:${JSON.stringify(payload)} — Project "${project.name}" has ${unsafeAgents.length} dirty/unmerged git worktree(s): ${summary}. Pass worktreeAction: "keep" to preserve worktrees on disk or "discard" to permanently remove them.`
        );
      }

      for (const agent of agents) {
        await ctx.sessionHost?.cleanupAgentSession?.(agent.agentId);
        if (!agent.worktreePath) {
          continue;
        }
        if (requestedAction === 'keep') {
          // Explicitly keep all managed worktrees & branches intact on disk.
          continue;
        }
        if (requestedAction === 'discard') {
          try {
            await ctx.worktreeManager.removeWorktree({
              workspaceRoot: project.workspaceRoot,
              worktreePath: agent.worktreePath,
              ...(agent.worktreeBranch ? { branchName: agent.worktreeBranch } : {}),
              force: true,
              deleteBranch: true
            });
          } catch {
            // Best-effort cleanup when discarding already-removed worktrees.
          }
          continue;
        }

        // Default (worktreeAction omitted): remove only provably clean worktrees; preserve any dirty/uninspectable worktrees!
        const safety = safetyByAgent.get(agent.agentId);
        if (safety?.safeToDelete) {
          try {
            await ctx.worktreeManager.removeWorktree({
              workspaceRoot: project.workspaceRoot,
              worktreePath: agent.worktreePath,
              ...(agent.worktreeBranch ? { branchName: agent.worktreeBranch } : {}),
              force: false,
              deleteBranch: true
            });
          } catch {
            // Leave worktree untouched on disk if non-forced removal fails.
          }
        }
      }
    }
    const deleted = ctx.orchestrator.deleteProject(projectId);
    return { ok: deleted, projectId };
  });

  ctx.registerMethod(
    'project.inspectGit',
    async (params): Promise<ProjectInspectGitRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      return ctx.orchestrator.inspectProjectGit(projectId);
    }
  );

  ctx.registerMethod('agent.create', async (params) => {
    const createParams: CreateAgentParams = {
      ...(params as unknown as CreateAgentParams)
    };
    const baseBranch = readRpcOptionalString(params, 'baseBranch')?.trim() || undefined;
    const reasoningEffort = readRpcOptionalReasoningEffort(params);
    const permissionMode = readRpcOptionalPermissionMode(params);
    if (baseBranch !== undefined) {
      createParams.baseBranch = baseBranch;
    }
    if (reasoningEffort !== undefined) {
      createParams.reasoningEffort = reasoningEffort;
    }
    if (permissionMode !== undefined) {
      createParams.permissionMode = permissionMode;
    }

    if (
      createParams.isolationMode === 'git_worktree' &&
      (!createParams.worktreePath || !createParams.worktreePath.trim()) &&
      typeof createParams.projectId === 'string' &&
      createParams.projectId.trim().length > 0
    ) {
      const project = await ctx.orchestrator.getProject(createParams.projectId);
      if (project) {
        const gitInfo = await inspectGitRepository(project.workspaceRoot);
        if (
          !gitInfo.isGitRepo ||
          gitInfo.worktreeSupported === false ||
          gitInfo.branches.length === 0
        ) {
          throw new OrchestratorValidationError(
            'Cannot enable git_worktree isolation: workspace must be a Git repository root with at least one commit.'
          );
        }
        const rawAlias = `${createParams.displayName ?? 'agent'}-${randomUUID().slice(0, 6)}`;
        const safeAlias = /[a-zA-Z0-9]/.test(rawAlias)
          ? rawAlias
          : `agent-${randomUUID().slice(0, 8)}`;
        try {
          const wt = await ctx.worktreeManager.createWorktree({
            projectId: project.projectId,
            workspaceRoot: project.workspaceRoot,
            alias: safeAlias,
            baseRef: baseBranch ?? gitInfo.currentBranch
          });
          createParams.worktreePath = wt.worktreePath;
          createParams.worktreeBranch = wt.branchName;
          if (!createParams.baseBranch && gitInfo.currentBranch) {
            createParams.baseBranch = gitInfo.currentBranch;
          }
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          throw new OrchestratorValidationError(
            `Failed to provision git_worktree isolation: ${detail}`
          );
        }
      }
    }

    if (typeof createParams.worktreePath === 'string' && createParams.worktreePath) {
      ctx.providerVault?.assertOutsideWorkspace(createParams.worktreePath);
    }
    const created = await ctx.orchestrator.createAgent(createParams);
    if (reasoningEffort !== undefined) {
      ctx.sessionHost?.setAgentReasoningEffort?.(created.agentId, reasoningEffort);
    }
    return created;
  });

  ctx.registerMethod('agent.list', async (params) => {
    const projectId = String(params.projectId ?? '');
    return ctx.orchestrator.listProjectAgents(projectId);
  });

  ctx.registerMethod('agent.updateState', async (params) => {
    const agentId = String(params.agentId ?? '');
    const lifecycleState = String(params.lifecycleState ?? '') as AgentLifecycleState;
    return ctx.orchestrator.updateAgentLifecycleState(agentId, lifecycleState);
  });

  ctx.registerMethod('agent.updateConfig', async (params): Promise<AgentInstanceSummary> => {
    const agentId = readRpcRequiredString(params, 'agentId');
    const displayName = readRpcOptionalString(params, 'displayName');
    const rawEngineType = readRpcOptionalString(params, 'engineType');
    if (
      rawEngineType !== undefined &&
      !VALID_AGENT_ENGINE_TYPES.has(rawEngineType as AgentEngineType)
    ) {
      throw new OrchestratorValidationError(
        `RPC parameter "engineType" must be native|bridge:opencode|bridge:codex, got "${rawEngineType}".`
      );
    }
    const modelId = readRpcOptionalString(params, 'modelId');
    const rawIsolationMode = readRpcOptionalString(params, 'isolationMode');
    if (
      rawIsolationMode !== undefined &&
      !VALID_ISOLATION_MODES.has(rawIsolationMode as WorkspaceIsolationMode)
    ) {
      throw new OrchestratorValidationError(
        `RPC parameter "isolationMode" must be shared_tree|git_worktree, got "${rawIsolationMode}".`
      );
    }
    const reasoningEffort = readRpcOptionalReasoningEffort(params);
    const permissionMode = readRpcOptionalPermissionMode(params);
    const archived = readRpcOptionalBoolean(params, 'archived');
    const forceWorktreeRemoval = readRpcOptionalBoolean(params, 'forceWorktreeRemoval') ?? false;

    const existing = ctx.orchestrator.store.getAgent(agentId);
    if (!existing) {
      throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
    }

    let provisionedWorktree: { worktreePath: string; branchName: string } | undefined;
    let shouldClearWorktree = false;

    if (rawIsolationMode === 'git_worktree' && !existing.worktreePath) {
      const project = ctx.orchestrator.store.getProject(existing.projectId);
      if (!project) {
        throw new OrchestratorNotFoundError(`Project not found: ${existing.projectId}`);
      }
      const gitInfo = await inspectGitRepository(project.workspaceRoot);
      if (
        !gitInfo.isGitRepo ||
        gitInfo.worktreeSupported === false ||
        gitInfo.branches.length === 0
      ) {
        throw new OrchestratorValidationError(
          'Cannot switch agent to git_worktree isolation: workspace must be a Git repository root with at least one commit.'
        );
      }
      const rawAlias = `${displayName ?? existing.displayName}-${randomUUID().slice(0, 6)}`;
      const safeAlias = /[a-zA-Z0-9]/.test(rawAlias)
        ? rawAlias
        : `agent-${randomUUID().slice(0, 8)}`;
      try {
        const wt = await ctx.worktreeManager.createWorktree({
          projectId: project.projectId,
          workspaceRoot: project.workspaceRoot,
          alias: safeAlias,
          baseRef: existing.baseBranch ?? gitInfo.currentBranch
        });
        ctx.providerVault?.assertOutsideWorkspace(wt.worktreePath);
        provisionedWorktree = {
          worktreePath: wt.worktreePath,
          branchName: wt.branchName
        };
      } catch (err) {
        if (err instanceof OrchestratorValidationError) {
          throw err;
        }
        const detail = err instanceof Error ? err.message : String(err);
        throw new OrchestratorValidationError(
          `Failed to provision git_worktree isolation: ${detail}`
        );
      }
    } else if (rawIsolationMode === 'shared_tree' && existing.worktreePath) {
      const project = ctx.orchestrator.store.getProject(existing.projectId);
      if (project) {
        if (!forceWorktreeRemoval) {
          const safety = await ctx.worktreeManager.inspectWorktreeSafety({
            workspaceRoot: project.workspaceRoot,
            worktreePath: existing.worktreePath,
            ...(existing.worktreeBranch ? { branchName: existing.worktreeBranch } : {}),
            ...(existing.baseBranch ? { baseRef: existing.baseBranch } : {})
          });
          if (safety.hasUncommittedChanges || safety.unmergedCommitCount > 0) {
            const reasons: string[] = [];
            if (safety.uninspectable) {
              reasons.push('worktree directory could not be inspected cleanly');
            }
            if (safety.dirtyFiles.length > 0) {
              const preview = safety.dirtyFiles.slice(0, 5).join(', ');
              const extra =
                safety.dirtyFiles.length > 5 ? ` (+${safety.dirtyFiles.length - 5} more)` : '';
              reasons.push(`${safety.dirtyFiles.length} uncommitted file(s): ${preview}${extra}`);
            }
            if (safety.unmergedCommitCount > 0) {
              const baseLabel = safety.baseRefUsed ?? existing.baseBranch ?? 'HEAD';
              reasons.push(
                `${safety.unmergedCommitCount} unmerged commit(s) ahead of "${baseLabel}"`
              );
            }
            throw new OrchestratorValidationError(
              `Refusing to remove dirty git worktree "${existing.worktreePath}" when switching to shared_tree (${reasons.join('; ')}). Commit, merge, or stash your changes first, or retry with forceWorktreeRemoval: true to discard them.`
            );
          }
        }
        try {
          await ctx.worktreeManager.removeWorktree({
            workspaceRoot: project.workspaceRoot,
            worktreePath: existing.worktreePath,
            ...(existing.worktreeBranch ? { branchName: existing.worktreeBranch } : {}),
            force: forceWorktreeRemoval,
            deleteBranch: true
          });
        } catch (err) {
          if (!forceWorktreeRemoval) {
            const detail = err instanceof Error ? err.message : String(err);
            if (!/is not registered under project repo|not a Git repository/i.test(detail)) {
              throw new OrchestratorValidationError(
                `Failed to safely remove git worktree when switching to shared_tree: ${detail}`
              );
            }
          }
        }
      }
      shouldClearWorktree = true;
    }

    let updated = ctx.orchestrator.updateAgentConfig({
      agentId,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(rawEngineType !== undefined ? { engineType: rawEngineType as AgentEngineType } : {}),
      ...(modelId !== undefined ? { modelId } : {}),
      ...(rawIsolationMode !== undefined
        ? { isolationMode: rawIsolationMode as WorkspaceIsolationMode }
        : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(permissionMode !== undefined ? { permissionMode } : {}),
      ...(archived !== undefined ? { archived } : {})
    });

    if (provisionedWorktree) {
      updated = await ctx.orchestrator.updateAgentWorktree(agentId, {
        isolationMode: 'git_worktree',
        worktreePath: provisionedWorktree.worktreePath,
        worktreeBranch: provisionedWorktree.branchName
      });
    } else if (shouldClearWorktree) {
      updated = await ctx.orchestrator.updateAgentWorktree(agentId, {
        isolationMode: 'shared_tree',
        worktreePath: null,
        worktreeBranch: null
      });
    }

    if (modelId !== undefined) {
      ctx.sessionHost?.clearAgentModelProfile?.(updated.agentId);
    }
    if (reasoningEffort !== undefined) {
      ctx.sessionHost?.setAgentReasoningEffort?.(updated.agentId, reasoningEffort);
    }
    return updated;
  });

  ctx.registerMethod(
    'agent.inspectDeleteSafety',
    async (params): Promise<AgentInspectDeleteSafetyRpcResult> => {
      const agentId = readRpcRequiredString(params, 'agentId');
      const expectedProjectId = readRpcOptionalString(params, 'projectId')?.trim() || undefined;
      const existingAgent = ctx.orchestrator.store.getAgent(agentId);
      if (!existingAgent) {
        return {
          agentId,
          hasWorktree: false,
          safeToDelete: true,
          dirtyFiles: [],
          untrackedFiles: [],
          unmergedCommitCount: 0
        };
      }
      if (expectedProjectId && existingAgent.projectId !== expectedProjectId) {
        throw new CrossProjectIsolationError(
          `Agent "${agentId}" belongs to project "${existingAgent.projectId}", not "${expectedProjectId}".`
        );
      }
      return inspectAgentWorktreeDeleteSafety(ctx.orchestrator, ctx.worktreeManager, existingAgent);
    }
  );

  ctx.registerMethod('agent.delete', async (params): Promise<AgentDeleteRpcResult> => {
    const agentId = readRpcRequiredString(params, 'agentId');
    const worktreeAction = readRpcOptionalWorktreeDeleteAction(params) ?? 'prompt';
    const existingAgent = ctx.orchestrator.store.getAgent(agentId);

    if (!existingAgent) {
      await ctx.sessionHost?.cleanupAgentSession?.(agentId);
      const deleted = ctx.orchestrator.deleteAgent(agentId);
      return { ok: deleted, agentId };
    }

    if (existingAgent.worktreePath && existingAgent.worktreePath.trim().length > 0) {
      const project = ctx.orchestrator.store.getProject(existingAgent.projectId);
      if (worktreeAction === 'prompt') {
        const safety = await inspectAgentWorktreeDeleteSafety(
          ctx.orchestrator,
          ctx.worktreeManager,
          existingAgent
        );
        if (!safety.safeToDelete) {
          throw new OrchestratorValidationError(
            `WORKTREE_DIRTY:${JSON.stringify(safety)} — Refusing to delete dirty git worktree "${existingAgent.worktreePath}" (${summarizeWorktreeUnsafety(safety)}). Pass worktreeAction: "keep" to preserve worktree files & branch on disk, or "discard" to permanently delete them.`
          );
        }
        await ctx.sessionHost?.cleanupAgentSession?.(agentId);
        if (project) {
          try {
            await ctx.worktreeManager.removeWorktree({
              workspaceRoot: project.workspaceRoot,
              worktreePath: existingAgent.worktreePath,
              ...(existingAgent.worktreeBranch ? { branchName: existingAgent.worktreeBranch } : {}),
              force: false,
              deleteBranch: true
            });
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            throw new OrchestratorValidationError(
              `WORKTREE_DIRTY:${JSON.stringify({ ...safety, safeToDelete: false, uninspectable: true })} — Refusing to force-delete worktree "${existingAgent.worktreePath}": ${detail}`
            );
          }
        }
      } else if (worktreeAction === 'keep') {
        // P0-01: Delete the agent session in SQLite while leaving worktree directory & branch intact on disk!
        await ctx.sessionHost?.cleanupAgentSession?.(agentId);
      } else {
        // worktreeAction === 'discard': explicitly requested destructive cleanup
        await ctx.sessionHost?.cleanupAgentSession?.(agentId);
        if (project) {
          try {
            await ctx.worktreeManager.removeWorktree({
              workspaceRoot: project.workspaceRoot,
              worktreePath: existingAgent.worktreePath,
              ...(existingAgent.worktreeBranch ? { branchName: existingAgent.worktreeBranch } : {}),
              force: true,
              deleteBranch: true
            });
          } catch {
            // Best-effort removal if directory/worktree was already manually unlinked.
          }
        }
      }
    } else {
      await ctx.sessionHost?.cleanupAgentSession?.(agentId);
    }

    const deleted = ctx.orchestrator.deleteAgent(agentId);
    return { ok: deleted, agentId };
  });

  ctx.registerMethod('agent.fork', async (params): Promise<AgentInstanceSummary> => {
    const agentId = readRpcRequiredString(params, 'agentId');
    const upToMessageId = readRpcOptionalString(params, 'upToMessageId');
    const lastMessageId = readRpcOptionalString(params, 'lastMessageId');
    const runId = readRpcOptionalString(params, 'runId');
    const rawIsolationMode = readRpcOptionalString(params, 'isolationMode');
    if (
      rawIsolationMode !== undefined &&
      !VALID_ISOLATION_MODES.has(rawIsolationMode as WorkspaceIsolationMode)
    ) {
      throw new OrchestratorValidationError(
        `RPC parameter "isolationMode" must be shared_tree|git_worktree, got "${rawIsolationMode}".`
      );
    }
    const displayName = readRpcOptionalString(params, 'displayName');
    const forkParams: AgentForkRpcParams = {
      agentId,
      ...(upToMessageId !== undefined ? { upToMessageId } : {}),
      ...(lastMessageId !== undefined ? { lastMessageId } : {}),
      ...(runId !== undefined ? { runId } : {}),
      ...(rawIsolationMode !== undefined
        ? { isolationMode: rawIsolationMode as WorkspaceIsolationMode }
        : {}),
      ...(displayName !== undefined ? { displayName } : {})
    };
    if (ctx.sessionHost?.forkAgent) {
      return ctx.sessionHost.forkAgent(forkParams);
    }
    throw new OrchestratorValidationError('agent.fork requires an active session host.');
  });

  ctx.registerMethod('agent.snapshot', async (params) => {
    const agentId = String(params.agentId ?? '');
    const snapshot = await ctx.orchestrator.buildGroupSnapshotForAgent(agentId);
    return { snapshot: snapshot ?? null };
  });

  if (ctx.generalWorkspaceRoot) {
    const generalRoot = ctx.generalWorkspaceRoot;
    ctx.registerMethod('chat.createStandalone', async (params): Promise<AgentInstanceSummary> => {
      const rawDisplayName = readRpcOptionalString(params, 'displayName');
      const displayName =
        rawDisplayName && rawDisplayName.trim().length > 0 ? rawDisplayName.trim() : 'New Chat';
      const rawEngineType = readRpcOptionalString(params, 'engineType');
      if (
        rawEngineType !== undefined &&
        !VALID_AGENT_ENGINE_TYPES.has(rawEngineType as AgentEngineType)
      ) {
        throw new OrchestratorValidationError(
          `RPC parameter "engineType" must be native|bridge:opencode|bridge:codex, got "${rawEngineType}".`
        );
      }
      const engineType = (rawEngineType as AgentEngineType | undefined) ?? 'native';
      const rawModelId = readRpcOptionalString(params, 'modelId');
      const configuredEnabled = ctx.runtimeSettings
        ?.listConfiguredModels()
        .find((item) => item.enabled);
      const defaultModelId =
        configuredEnabled?.modelId ?? ctx.modelRegistry?.list()[0]?.id ?? 'gpt-4.1';
      const modelId =
        rawModelId && rawModelId.trim().length > 0 ? rawModelId.trim() : defaultModelId;
      const reasoningEffort = readRpcOptionalReasoningEffort(params);
      const permissionMode = readRpcOptionalPermissionMode(params);

      const generalProject = await ctx.orchestrator.ensureGeneralWorkspace(generalRoot);
      const created = await ctx.orchestrator.createAgent({
        projectId: generalProject.projectId,
        displayName,
        engineType,
        modelId,
        ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
        ...(permissionMode !== undefined ? { permissionMode } : {})
      });
      if (reasoningEffort !== undefined) {
        ctx.sessionHost?.setAgentReasoningEffort?.(created.agentId, reasoningEffort);
      }
      return created;
    });
  }
}
