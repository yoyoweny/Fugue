import type {
  AgentDeleteRpcResult,
  AgentEngineType,
  AgentForkRpcParams,
  AgentInspectDeleteSafetyRpcResult,
  AgentInstanceSummary,
  AgentLifecycleState,
  WorkspaceIsolationMode
} from '@fugue/protocol';
import {
  CrossProjectIsolationError,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type CreateAgentParams
} from '../orchestrator.js';
import {
  detachAgentWorktreeForSharedTree,
  inspectAgentWorktreeDeleteSafety,
  persistAgentAcpConfigOptions,
  provisionAgentGitWorktree,
  resolveEffortSyncFromAcpOptions,
  sanitizeWorkspaceErrorDetail,
  summarizeWorktreeUnsafety,
  type ProjectRpcRegistrationContext
} from './project-worktree-rpc.js';
import {
  isSupportedRpcAgentEngineType,
  readRpcOptionalBoolean,
  readRpcOptionalPermissionMode,
  readRpcOptionalReasoningEffort,
  readRpcOptionalString,
  readRpcOptionalStringRecord,
  readRpcOptionalWorktreeDeleteAction,
  readRpcRequiredString,
  VALID_ISOLATION_MODES
} from './rpc-utils.js';

export function registerAgentRpcMethods(ctx: ProjectRpcRegistrationContext): void {
  ctx.registerMethod('agent.create', async (params) => {
    const createParams: CreateAgentParams = {
      ...(params as unknown as CreateAgentParams)
    };
    const baseBranch = readRpcOptionalString(params, 'baseBranch')?.trim() || undefined;
    const providerId = readRpcOptionalString(params, 'providerId')?.trim().toLowerCase() || undefined;
    const reasoningEffort = readRpcOptionalReasoningEffort(params);
    const permissionMode = readRpcOptionalPermissionMode(params);
    if (baseBranch !== undefined) {
      createParams.baseBranch = baseBranch;
    }
    if (providerId !== undefined) {
      createParams.providerId = providerId;
    } else {
      delete createParams.providerId;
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
        const provisioned = await provisionAgentGitWorktree({
          worktreeManager: ctx.worktreeManager,
          project,
          aliasPrefix: createParams.displayName ?? 'agent',
          ...(baseBranch !== undefined ? { baseRef: baseBranch } : {}),
          actionLabel: 'enable'
        });
        createParams.worktreePath = provisioned.worktreePath;
        createParams.worktreeBranch = provisioned.branchName;
        if (!createParams.baseBranch && provisioned.currentBranch) {
          createParams.baseBranch = provisioned.currentBranch;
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
    if (rawEngineType !== undefined && !isSupportedRpcAgentEngineType(rawEngineType)) {
      throw new OrchestratorValidationError(
        `RPC parameter "engineType" must be native|bridge:opencode|bridge:codex|acp:<preset>|acp:custom:<id>, got "${rawEngineType}".`
      );
    }
    const modelId = readRpcOptionalString(params, 'modelId');
    const providerId = readRpcOptionalString(params, 'providerId')?.trim().toLowerCase() || undefined;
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
    const acpConfigOptions = readRpcOptionalStringRecord(params, 'acpConfigOptions');
    const archived = readRpcOptionalBoolean(params, 'archived');
    const forceWorktreeRemoval = readRpcOptionalBoolean(params, 'forceWorktreeRemoval') ?? false;

    const existing = ctx.orchestrator.store.getAgent(agentId);
    if (!existing) {
      throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
    }

    let provisionedWorktree: { worktreePath: string; branchName: string } | undefined;
    let shouldClearWorktree = false;
    const isChangingIsolation =
      (rawIsolationMode !== undefined && rawIsolationMode !== existing.isolationMode) ||
      (rawIsolationMode === 'shared_tree' && Boolean(existing.worktreePath)) ||
      (rawIsolationMode === 'git_worktree' && !existing.worktreePath);
    if (isChangingIsolation && ctx.sessionHost?.isAgentRunning?.(agentId)) {
      throw new OrchestratorValidationError(
        `Cannot change isolationMode while agent "${agentId}" has an active run.`
      );
    }

    if (rawIsolationMode === 'git_worktree' && !existing.worktreePath) {
      const project = ctx.orchestrator.store.getProject(existing.projectId);
      if (!project) {
        throw new OrchestratorNotFoundError(`Project not found: ${existing.projectId}`);
      }
      await ctx.sessionHost?.evictBridgeSessions?.(agentId);
      const provisioned = await provisionAgentGitWorktree({
        worktreeManager: ctx.worktreeManager,
        providerVault: ctx.providerVault,
        project,
        aliasPrefix: displayName ?? existing.displayName,
        ...(existing.baseBranch ? { baseRef: existing.baseBranch } : {}),
        actionLabel: 'switch',
        checkVaultOutsideWorkspace: true
      });
      provisionedWorktree = {
        worktreePath: provisioned.worktreePath,
        branchName: provisioned.branchName
      };
    } else if (rawIsolationMode === 'shared_tree' && existing.worktreePath) {
      const project = ctx.orchestrator.store.getProject(existing.projectId);
      if (project) {
        await detachAgentWorktreeForSharedTree({
          worktreeManager: ctx.worktreeManager, project, agent: existing, forceWorktreeRemoval,
          beforeRemove: async () => { await ctx.sessionHost?.evictBridgeSessions?.(agentId); }
        });
      }
      shouldClearWorktree = true;
    }

    const targetEngineForHandle = (rawEngineType as AgentEngineType | undefined) ?? existing.engineType;
    const existingHandleForEffort =
      targetEngineForHandle !== 'native'
        ? ctx.orchestrator.store.getEngineHandle(agentId, targetEngineForHandle)
        : undefined;
    const effectiveEffortPatch = resolveEffortSyncFromAcpOptions(
      reasoningEffort,
      acpConfigOptions,
      existingHandleForEffort?.configOptions
    );

    let updated = ctx.orchestrator.updateAgentConfig({
      agentId,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(rawEngineType !== undefined ? { engineType: rawEngineType as AgentEngineType } : {}),
      ...(modelId !== undefined ? { modelId } : {}),
      ...(providerId !== undefined ? { providerId } : {}),
      ...(rawIsolationMode !== undefined ? { isolationMode: rawIsolationMode as WorkspaceIsolationMode } : {}),
      ...(effectiveEffortPatch !== undefined ? { reasoningEffort: effectiveEffortPatch } : {}),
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

    if (
      provisionedWorktree ||
      shouldClearWorktree ||
      updated.isolationMode !== existing.isolationMode ||
      updated.worktreePath !== existing.worktreePath
    ) {
      ctx.orchestrator.store.invalidateEngineHandlesAfterTurn(updated.agentId, 0, Date.now());
      await ctx.sessionHost?.evictBridgeSessions?.(updated.agentId);
    }

    if (acpConfigOptions && updated.engineType !== 'native') {
      const discovered = ctx.sessionHost?.getBridgeDiscoveredMetadata?.(updated.engineType)?.configOptions;
      persistAgentAcpConfigOptions(ctx.orchestrator, updated, acpConfigOptions, discovered);
    }

    if (modelId !== undefined || providerId !== undefined) {
      await ctx.sessionHost?.clearAgentModelProfile?.(updated.agentId);
      if (modelId !== undefined && modelId !== existing.modelId) {
        await ctx.sessionHost?.onAgentModelChanged?.(updated.agentId, existing.modelId, updated.modelId);
      }
    }
    if (effectiveEffortPatch !== undefined) {
      ctx.sessionHost?.setAgentReasoningEffort?.(updated.agentId, effectiveEffortPatch);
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
            `WORKTREE_DIRTY:${JSON.stringify(safety)} — Refusing to delete dirty isolated branch workspace "${existingAgent.worktreePath}" (${summarizeWorktreeUnsafety(safety)}). Choose "keep" to preserve branch files on disk, or "discard" to permanently delete them.`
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
            const detail = sanitizeWorkspaceErrorDetail(err instanceof Error ? err.message : String(err));
            throw new OrchestratorValidationError(`WORKTREE_DIRTY:${JSON.stringify({ ...safety, safeToDelete: false, uninspectable: true })} — Refusing to force-delete isolated branch workspace "${existingAgent.worktreePath}": ${detail}`);
          }
        }
      } else if (worktreeAction === 'keep') {
        await ctx.sessionHost?.cleanupAgentSession?.(agentId);
      } else {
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
      if (rawEngineType !== undefined && !isSupportedRpcAgentEngineType(rawEngineType)) {
        throw new OrchestratorValidationError(
          `RPC parameter "engineType" must be native|bridge:opencode|bridge:codex|acp:<preset>|acp:custom:<id>, got "${rawEngineType}".`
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
      const providerId =
        readRpcOptionalString(params, 'providerId')?.trim().toLowerCase() || undefined;
      const reasoningEffort = readRpcOptionalReasoningEffort(params);
      const permissionMode = readRpcOptionalPermissionMode(params);

      const generalProject = await ctx.orchestrator.ensureGeneralWorkspace(generalRoot);
      const created = await ctx.orchestrator.createAgent({
        projectId: generalProject.projectId,
        displayName,
        engineType,
        modelId,
        ...(providerId !== undefined ? { providerId } : {}),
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
