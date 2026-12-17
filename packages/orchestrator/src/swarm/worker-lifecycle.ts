import {
  isExternalEngineType,
  isValidAgentEngineType,
  type AgentEngineType,
  type AgentInstanceSummary,
  type SwarmWorkerStatus,
  type SwarmWorkspaceMode
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorNotFoundError,
  OrchestratorValidationError
} from '../orchestrator.js';
import { appendBoardEntry } from './board-service.js';
import { ensureActiveSessionForCoordinator, syncCollabGroupMembers } from './session-init.js';
import type { SwarmServiceContext, SwarmWorkerInternal } from './types.js';

export {
  ensureActiveSessionForCoordinator,
  requireOrInitSessionForPost,
  syncCollabGroupMembers
} from './session-init.js';

export async function spawnSwarmWorker(
  ctx: SwarmServiceContext,
  params: {
    projectId: string;
    coordinatorAgentId: string;
    name: string;
    roleDirective: string;
    brief: string;
    modelId?: string;
    engineType?: AgentEngineType;
    workspaceMode: SwarmWorkspaceMode;
    title?: string;
    goal?: string;
    fallbackGoal?: string;
    signal?: AbortSignal;
  }
): Promise<{
  swarmId: string;
  worker: SwarmWorkerStatus;
  boardSeq: number;
}> {
  if (ctx.isClosed() || params.signal?.aborted) {
    throw new OrchestratorValidationError('Swarm worker spawn cancelled.');
  }
  const coordinator = ctx.orchestrator.store.getAgent(params.coordinatorAgentId);
  if (!coordinator) {
    throw new OrchestratorNotFoundError(
      `Coordinator agent not found: ${params.coordinatorAgentId}`
    );
  }
  const project = ctx.orchestrator.store.getProject(params.projectId);
  if (!project) {
    throw new OrchestratorNotFoundError(`Project not found: ${params.projectId}`);
  }

  const session = await ensureActiveSessionForCoordinator(ctx, {
    projectId: params.projectId,
    coordinatorAgentId: params.coordinatorAgentId,
    ...(params.title ? { title: params.title } : {}),
    ...(params.goal ?? params.fallbackGoal ? { goal: params.goal ?? params.fallbackGoal } : {})
  });
  const expectedStopGen = session.stopGeneration;
  const isStoppedOrAborted = (): boolean =>
    ctx.isClosed() ||
    Boolean(params.signal?.aborted) ||
    session.status !== 'active' ||
    session.stopGeneration !== expectedStopGen;

  if (isStoppedOrAborted()) {
    throw new OrchestratorValidationError(
      `Swarm "${session.swarmId}" has been stopped; worker "@${params.name}" admission cancelled.`
    );
  }

  if (session.workersByName.has(params.name)) {
    throw new OrchestratorValidationError(
      `Swarm worker "@${params.name}" already exists in swarm "${session.swarmId}". Pick a distinct worker name.`
    );
  }

  const liveMaxWorkers = ctx.resolveMaxWorkers();
  session.maxWorkers = liveMaxWorkers;
  const activeWorkerCount = Array.from(session.workersByName.values()).filter(
    (w) => w.state !== 'done' && w.state !== 'stopped'
  ).length;
  if (activeWorkerCount >= liveMaxWorkers) {
    throw new OrchestratorValidationError(
      `Swarm worker limit reached (${liveMaxWorkers} active workers max). Retire a finished worker before spawning another.`
    );
  }

  const trimmedRequestedModel = params.modelId?.trim();
  const resolvedEngineType: AgentEngineType =
    params.engineType ??
    (trimmedRequestedModel && isExternalEngineType(trimmedRequestedModel)
      ? trimmedRequestedModel
      : !trimmedRequestedModel
        ? coordinator.engineType
        : 'native');
  if (!isValidAgentEngineType(resolvedEngineType)) {
    throw new OrchestratorValidationError(
      `Unsupported Swarm worker engineType: "${String(resolvedEngineType)}".`
    );
  }
  const resolvedModelId =
    trimmedRequestedModel ||
    (resolvedEngineType !== 'native' && coordinator.engineType !== resolvedEngineType
      ? resolvedEngineType
      : coordinator.modelId);
  let effectiveWorkspaceMode: SwarmWorkspaceMode = 'inherit';
  let worktreePath: string | undefined;
  let worktreeBranch: string | undefined;

  const cleanupProvisionedWorktree = async (): Promise<void> => {
    if (!worktreePath || !ctx.worktreeManager) {
      return;
    }
    await ctx.worktreeManager
      .removeWorktree({
        workspaceRoot: project.workspaceRoot,
        worktreePath,
        ...(worktreeBranch ? { branchName: worktreeBranch } : {}),
        force: true,
        deleteBranch: true
      })
      .catch(() => {});
  };

  // P1-12: Never silently fall back from requested isolated worktree mode to shared execution!
  if (params.workspaceMode === 'worktree') {
    if (params.projectId === GENERAL_WORKSPACE_PROJECT_ID) {
      throw new OrchestratorValidationError(
        'Cannot spawn isolated worktree worker in standalone chat (no Git repository). Pass workspaceMode="inherit" explicitly if shared execution is intended.'
      );
    }
    if (!ctx.worktreeManager) {
      throw new OrchestratorValidationError(
        'Cannot spawn isolated worktree worker: GitWorktreeManager is not configured. Pass workspaceMode="inherit" explicitly if shared execution is intended.'
      );
    }
    try {
      const wt = await ctx.worktreeManager.createWorktree({
        projectId: params.projectId,
        workspaceRoot: project.workspaceRoot,
        alias: `${session.swarmId.slice(-6)}-${params.name}`
      });
      effectiveWorkspaceMode = 'worktree';
      worktreePath = wt.worktreePath;
      worktreeBranch = wt.branchName;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new OrchestratorValidationError(
        `Failed to provision isolated Git worktree for Swarm worker "@${params.name}": ${detail}. Resolve the repository issue or explicitly specify workspaceMode="inherit".`
      );
    }

    if (isStoppedOrAborted()) {
      await cleanupProvisionedWorktree();
      throw new OrchestratorValidationError(
        `Swarm "${session.swarmId}" stopped during worktree provisioning for "@${params.name}"; partial worktree cleaned up.`
      );
    }
  }

  let workerAgent: AgentInstanceSummary;
  try {
    workerAgent = await ctx.orchestrator.createAgent({
      projectId: params.projectId,
      displayName: `Swarm · @${params.name}`,
      engineType: resolvedEngineType,
      modelId: resolvedModelId,
      isolationMode: effectiveWorkspaceMode === 'worktree' ? 'git_worktree' : 'shared_tree',
      ...(worktreePath !== undefined ? { worktreePath } : {}),
      ...(worktreeBranch !== undefined ? { worktreeBranch } : {}),
      ...(coordinator.permissionMode !== undefined
        ? { permissionMode: coordinator.permissionMode }
        : {})
    });
  } catch (err) {
    await cleanupProvisionedWorktree();
    throw err;
  }

  if (isStoppedOrAborted() || session.workersByName.has(params.name)) {
    ctx.orchestrator.store.deleteAgent(workerAgent.agentId);
    await cleanupProvisionedWorktree();
    throw new OrchestratorValidationError(
      `Swarm "${session.swarmId}" stopped before worker "@${params.name}" admission completed; partial worker cleaned up.`
    );
  }

  const worker: SwarmWorkerInternal = {
    agentId: workerAgent.agentId,
    name: params.name,
    roleDirective: params.roleDirective,
    modelId: resolvedModelId,
    state: 'working',
    workspaceMode: effectiveWorkspaceMode,
    tokensUsed: 0,
    turnsCompleted: 0
  };

  session.workersByName.set(worker.name, worker);
  session.workersByAgentId.set(worker.agentId, worker);
  ctx.sessionByAgentId.set(worker.agentId, session);

  await syncCollabGroupMembers(ctx, session);

  if (isStoppedOrAborted()) {
    session.workersByName.delete(worker.name);
    session.workersByAgentId.delete(worker.agentId);
    ctx.sessionByAgentId.delete(worker.agentId);
    ctx.orchestrator.store.deleteAgent(worker.agentId);
    await cleanupProvisionedWorktree();
    await syncCollabGroupMembers(ctx, session).catch(() => {});
    throw new OrchestratorValidationError(
      `Swarm "${session.swarmId}" stopped before worker "@${params.name}" dispatch; cleaned up unfinished provisioning.`
    );
  }

  const briefContent = params.brief.startsWith(`@${worker.name}`)
    ? params.brief
    : `@${worker.name} ${params.brief}`;
  const entry = appendBoardEntry(ctx, session, {
    authorName: 'coordinator',
    authorAgentId: session.coordinatorAgentId,
    content: briefContent,
    mentions: [worker.name]
  });
  worker.lastBoardSeq = entry.seq;

  ctx.clearWatchdog(session);
  session.watchdogLastNudgedSeq = -1;
  session.updatedAt = ctx.nowFn();
  ctx.emitSwarmUpdated(session);

  const assignmentPrompt = [
    `[Swarm Assignment | swarm=${session.swarmId} | role=@${worker.name} | board=#${entry.seq}]`,
    `Role & Ownership: ${worker.roleDirective}`,
    `Assignment:`,
    params.brief,
    '',
    `When finished (or if blocked), call swarm_post_board tagging @coordinator (prefix completed deliverables with "[done]").`
  ].join('\n');

  if (!isStoppedOrAborted()) {
    void ctx.sessionHost
      .deliverSwarmMessage(session.projectId, worker.agentId, assignmentPrompt)
      .then(async () => {
        if (session.stopGeneration !== expectedStopGen || session.status !== 'active') {
          ctx.sessionHost.clearAgentInbox(worker.agentId);
          await ctx.sessionHost
            .abortAgent({ projectId: session.projectId, agentId: worker.agentId })
            .catch(() => {});
        }
      })
      .catch(() => {
        if (session.status === 'active') {
          worker.state = 'error';
          session.updatedAt = ctx.nowFn();
          ctx.emitSwarmUpdated(session);
        }
      });
  }

  return {
    swarmId: session.swarmId,
    worker: {
      agentId: worker.agentId,
      name: worker.name,
      roleDirective: worker.roleDirective,
      modelId: worker.modelId,
      state: worker.state,
      workspaceMode: worker.workspaceMode,
      tokensUsed: worker.tokensUsed,
      turnsCompleted: worker.turnsCompleted,
      lastBoardSeq: worker.lastBoardSeq
    },
    boardSeq: entry.seq
  };
}
