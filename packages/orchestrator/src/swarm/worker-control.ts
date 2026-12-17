import type { SwarmSessionSnapshot, SwarmWorkerStatus } from '@fugue/protocol';
import { OrchestratorNotFoundError } from '../orchestrator.js';
import { appendBoardEntry } from './board-service.js';
import { cloneSnapshot, collectAllMemberAgentIds } from './helpers.js';
import { ensureSessionHydratedByAgent } from './session-recovery.js';
import type {
  SwarmRunCompletionInfo,
  SwarmServiceContext,
  SwarmSessionInternal
} from './types.js';
import { syncCollabGroupMembers } from './session-init.js';

export async function retireSwarmWorker(
  ctx: SwarmServiceContext,
  projectId: string,
  coordinatorAgentId: string,
  rawNameOrId: string,
  summary?: string
): Promise<{
  ok: boolean;
  swarmId: string;
  worker: SwarmWorkerStatus;
  swarmStatus: SwarmSessionSnapshot['status'];
}> {
  const session =
    ctx.sessionByCoordinatorId.get(coordinatorAgentId) ??
    ensureSessionHydratedByAgent(ctx, coordinatorAgentId);
  if (
    !session ||
    session.projectId !== projectId ||
    session.coordinatorAgentId !== coordinatorAgentId
  ) {
    throw new OrchestratorNotFoundError(
      `No Swarm session owned by coordinator "${coordinatorAgentId}".`
    );
  }

  const cleaned = rawNameOrId.trim().replace(/^@+/, '');
  const worker =
    session.workersByName.get(cleaned.toLowerCase()) ?? session.workersByAgentId.get(cleaned);
  if (!worker) {
    throw new OrchestratorNotFoundError(
      `Swarm worker "${rawNameOrId}" not found in swarm "${session.swarmId}".`
    );
  }

  session.waiters.delete(worker.agentId);
  ctx.sessionHost.clearAgentInbox(worker.agentId);
  worker.state = 'done';

  await ctx.sessionHost
    .abortAgent({ projectId: session.projectId, agentId: worker.agentId })
    .catch(() => {});

  if (summary && summary.length > 0) {
    appendBoardEntry(ctx, session, {
      authorName: 'coordinator',
      authorAgentId: coordinatorAgentId,
      content: `Retired @${worker.name}: ${summary}`,
      mentions: []
    });
  }

  const remainingActive = Array.from(session.workersByName.values()).filter(
    (w) => w.state !== 'done'
  );
  if (
    remainingActive.length === 0 &&
    session.workersByName.size > 0 &&
    session.status === 'active'
  ) {
    session.status = 'completed';
    ctx.clearWatchdog(session);
    await syncCollabGroupMembers(ctx, session).catch(() => {});
  }

  session.updatedAt = ctx.nowFn();
  ctx.emitSwarmUpdated(session);

  return {
    ok: true,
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
      ...(worker.lastBoardSeq !== undefined ? { lastBoardSeq: worker.lastBoardSeq } : {})
    },
    swarmStatus: session.status
  };
}

export async function stopAllSwarmSession(
  ctx: SwarmServiceContext,
  session: SwarmSessionInternal
): Promise<SwarmSessionSnapshot> {
  ctx.clearWatchdog(session);
  session.stopGeneration += 1;
  const wasAlreadyStopped = session.status === 'stopped';
  session.status = 'stopped';
  session.stoppedWhileCoordinatorRunning = ctx.sessionHost.isAgentRunning(
    session.coordinatorAgentId
  );
  session.waiters.clear();
  session.updatedAt = ctx.nowFn();

  const memberIds = collectAllMemberAgentIds(session);
  for (const memberId of memberIds) {
    ctx.sessionHost.clearAgentInbox(memberId);
  }

  for (const worker of session.workersByName.values()) {
    if (worker.state !== 'done') {
      worker.state = 'stopped';
    }
  }

  if (!wasAlreadyStopped) {
    appendBoardEntry(ctx, session, {
      authorName: 'system',
      authorAgentId: 'system:swarm',
      content: 'Swarm stopped by user.',
      mentions: []
    });
  }

  // Persist stopped status immediately before awaiting aborts so crashes never lose state.
  ctx.persistSession(session);

  await Promise.all(
    memberIds.map((memberId) =>
      ctx.sessionHost.abortAgent({ projectId: session.projectId, agentId: memberId }).catch(() => {})
    )
  );
  for (const memberId of memberIds) {
    ctx.sessionHost.clearAgentInbox(memberId);
  }

  return ctx.emitSwarmUpdated(session);
}

export function updateSwarmSessionMetadata(
  ctx: SwarmServiceContext,
  session: SwarmSessionInternal,
  patch: { title?: string; goal?: string }
): SwarmSessionSnapshot {
  let changed = false;
  const nextTitle = patch.title?.trim();
  const nextGoal = patch.goal?.trim();
  if (nextTitle && nextTitle !== session.title) {
    session.title = nextTitle;
    changed = true;
  }
  if (nextGoal && nextGoal !== session.goal) {
    session.goal = nextGoal;
    changed = true;
  }
  if (changed) {
    session.updatedAt = ctx.nowFn();
    return ctx.emitSwarmUpdated(session);
  }
  return cloneSnapshot(session);
}

export function updateSwarmWorkerModel(
  ctx: SwarmServiceContext,
  session: SwarmSessionInternal,
  workerNameOrAgentId: string,
  modelId: string
): SwarmSessionSnapshot | null {
  const cleaned = workerNameOrAgentId.trim().replace(/^@+/, '');
  const worker =
    session.workersByName.get(cleaned.toLowerCase()) ?? session.workersByAgentId.get(cleaned);
  if (!worker) {
    return null;
  }
  const trimmedModel = modelId.trim();
  if (trimmedModel.length === 0) {
    return null;
  }
  worker.modelId = trimmedModel;
  try {
    ctx.orchestrator.store.updateAgentConfig({
      agentId: worker.agentId,
      modelId: trimmedModel
    });
  } catch {
    // Best-effort agent config sync.
  }
  session.updatedAt = ctx.nowFn();
  return ctx.emitSwarmUpdated(session);
}

export function handleAgentRunCompleted(
  ctx: SwarmServiceContext,
  info: SwarmRunCompletionInfo
): void {
  if (ctx.isClosed()) {
    return;
  }
  const session = ensureSessionHydratedByAgent(ctx, info.agentId);
  if (!session || session.projectId !== info.projectId) {
    return;
  }

  if (info.agentId === session.coordinatorAgentId && session.stoppedWhileCoordinatorRunning) {
    session.stoppedWhileCoordinatorRunning = false;
  }

  const worker = session.workersByAgentId.get(info.agentId);
  let mutated = false;

  if (worker) {
    if (info.tokensDelta > 0) {
      worker.tokensUsed += info.tokensDelta;
      mutated = true;
    }
    if (info.turnsDelta > 0) {
      worker.turnsCompleted += info.turnsDelta;
      mutated = true;
    }

    let nextState = worker.state;
    if (session.status === 'stopped') {
      nextState = worker.state === 'done' ? 'done' : 'stopped';
    } else if (worker.state !== 'done') {
      if (info.status === 'failed') {
        nextState = 'error';
      } else if (info.status === 'aborted') {
        nextState = 'stopped';
      } else if (ctx.sessionHost.isAgentRunning(info.agentId)) {
        nextState = 'working';
      } else {
        nextState = 'waiting';
      }
    }

    if (nextState !== worker.state) {
      worker.state = nextState;
      mutated = true;
    }
  }

  if (mutated) {
    session.updatedAt = ctx.nowFn();
    ctx.emitSwarmUpdated(session);
  }

  if (session.status === 'active') {
    ctx.maybeScheduleWatchdog(session);
  }
}

export function handleCleanupAgent(ctx: SwarmServiceContext, agentId: string): void {
  const session = ctx.sessionByAgentId.get(agentId);
  if (!session) {
    return;
  }
  session.waiters.delete(agentId);
  if (session.coordinatorAgentId === agentId) {
    ctx.clearWatchdog(session);
    session.stopGeneration += 1;
    session.status = 'stopped';
    session.stoppedWhileCoordinatorRunning = false;
    session.updatedAt = ctx.nowFn();
    ctx.persistSession(session);
    return;
  }

  const worker = session.workersByAgentId.get(agentId);
  if (worker && worker.state !== 'done' && worker.state !== 'stopped') {
    worker.state = 'stopped';
    session.updatedAt = ctx.nowFn();
    ctx.persistSession(session);
  }
}
