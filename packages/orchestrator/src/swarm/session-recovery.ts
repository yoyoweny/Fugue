import type {
  SwarmBoardEntry,
  SwarmSessionSnapshot,
  SwarmWorkerState
} from '@fugue/protocol';
import { cloneSnapshot } from './helpers.js';
import type {
  SwarmServiceContext,
  SwarmSessionInternal,
  SwarmWorkerInternal
} from './types.js';

export function persistSwarmSession(
  ctx: SwarmServiceContext,
  session: SwarmSessionInternal,
  snapshot: SwarmSessionSnapshot = cloneSnapshot(session)
): void {
  try {
    ctx.orchestrator.store.upsertSwarmSession(snapshot);
  } catch {
    // Best-effort SQLite persistence if project/agent was concurrently deleted.
  }
}

export function emitSwarmSessionUpdated(
  ctx: SwarmServiceContext,
  session: SwarmSessionInternal
): SwarmSessionSnapshot {
  const snapshot = cloneSnapshot(session);
  persistSwarmSession(ctx, session, snapshot);
  try {
    ctx.orchestrator.recordEvent({
      projectId: session.projectId,
      agentId: session.coordinatorAgentId,
      groupId: session.groupId,
      runId: session.swarmId,
      timestamp: ctx.nowFn(),
      payload: {
        type: 'swarm.updated',
        swarm: snapshot
      }
    });
  } catch {
    // Best-effort event broadcast if project/agent was concurrently deleted.
  }
  return snapshot;
}

/**
 * Hydrates a persisted `SwarmSessionSnapshot` into the live in-memory topology registry,
 * reconciling any stale `'working'` workers left behind by a daemon restart cleanly to
 * `'waiting'` (active swarm) or `'stopped'` (stopped swarm) while preserving full worker
 * metadata, roles, models, and board history.
 */
export function hydrateSnapshotIntoRegistry(
  ctx: SwarmServiceContext,
  snap: SwarmSessionSnapshot
): SwarmSessionInternal | undefined {
  const existing = ctx.sessionsBySwarmId.get(snap.swarmId);
  if (existing) {
    return existing;
  }

  if (!ctx.orchestrator.store.getProject(snap.projectId)) {
    return undefined;
  }
  if (!ctx.orchestrator.store.getAgent(snap.coordinatorAgentId)) {
    return undefined;
  }

  const wasActive = snap.status === 'active';
  const status: SwarmSessionInternal['status'] = snap.status;
  const workersByName = new Map<string, SwarmWorkerInternal>();
  const workersByAgentId = new Map<string, SwarmWorkerInternal>();
  let workerStateChanged = false;

  for (const w of snap.workers) {
    let reconciledState: SwarmWorkerState = w.state;
    if (w.state === 'working') {
      if (wasActive) {
        ctx.interruptedWorkerAgentsOnBoot.add(w.agentId);
        reconciledState = 'waiting';
      } else {
        reconciledState = 'stopped';
      }
    }
    if (reconciledState !== w.state) {
      workerStateChanged = true;
    }
    const workerInternal: SwarmWorkerInternal = {
      agentId: w.agentId,
      name: w.name,
      roleDirective: w.roleDirective,
      modelId: w.modelId,
      state: reconciledState,
      workspaceMode: w.workspaceMode,
      tokensUsed: w.tokensUsed,
      turnsCompleted: w.turnsCompleted,
      ...(w.lastBoardSeq !== undefined ? { lastBoardSeq: w.lastBoardSeq } : {})
    };
    workersByName.set(workerInternal.name, workerInternal);
    workersByAgentId.set(workerInternal.agentId, workerInternal);
  }

  const boardMessages: SwarmBoardEntry[] = snap.boardMessages.map((entry) => ({
    seq: entry.seq,
    authorName: entry.authorName,
    authorAgentId: entry.authorAgentId,
    content: entry.content,
    mentions: [...entry.mentions],
    timestamp: entry.timestamp
  }));

  const session: SwarmSessionInternal = {
    swarmId: snap.swarmId,
    groupId: snap.groupId,
    projectId: snap.projectId,
    coordinatorAgentId: snap.coordinatorAgentId,
    title: snap.title,
    goal: snap.goal,
    status,
    stopGeneration: 0,
    stoppedWhileCoordinatorRunning: false,
    maxWorkers: snap.maxWorkers,
    workersByName,
    workersByAgentId,
    boardMessages,
    waiters: new Map(),
    watchdogLastNudgedSeq: boardMessages[boardMessages.length - 1]?.seq ?? -1,
    createdAt: snap.createdAt,
    updatedAt: snap.updatedAt
  };

  ctx.sessionsBySwarmId.set(session.swarmId, session);

  const prevCoordSession = ctx.sessionByCoordinatorId.get(session.coordinatorAgentId);
  if (!prevCoordSession || prevCoordSession.status !== 'active' || session.status === 'active') {
    ctx.sessionByCoordinatorId.set(session.coordinatorAgentId, session);
    ctx.sessionByAgentId.set(session.coordinatorAgentId, session);
  }
  for (const worker of workersByAgentId.values()) {
    const prevWorkerSession = ctx.sessionByAgentId.get(worker.agentId);
    if (!prevWorkerSession || prevWorkerSession.status !== 'active' || session.status === 'active') {
      ctx.sessionByAgentId.set(worker.agentId, session);
    }
  }

  if (workerStateChanged) {
    ctx.persistSession(session);
  }
  if (status === 'active') {
    ctx.maybeScheduleWatchdog(session);
  }

  return session;
}

/**
 * Restores all persisted swarm sessions and worker topologies from SQLite on boot
 * (idempotent: already-hydrated sessions are retained intact).
 */
export function restorePersistedSwarms(ctx: SwarmServiceContext): SwarmSessionSnapshot[] {
  let persisted: SwarmSessionSnapshot[];
  try {
    persisted = ctx.orchestrator.store.listSwarmSessions();
  } catch {
    return [];
  }

  const hydrated: SwarmSessionSnapshot[] = [];
  for (const snap of persisted) {
    const session = hydrateSnapshotIntoRegistry(ctx, snap);
    if (session) {
      hydrated.push(cloneSnapshot(session));
    }
  }
  return hydrated;
}

/**
 * Looks up a swarm session by `swarmId` in memory, falling back to on-demand SQLite hydration.
 */
export function ensureSessionHydratedById(
  ctx: SwarmServiceContext,
  swarmId: string
): SwarmSessionInternal | undefined {
  const existing = ctx.sessionsBySwarmId.get(swarmId);
  if (existing) {
    return existing;
  }
  try {
    const snap = ctx.orchestrator.store.getSwarmSession(swarmId);
    return snap ? hydrateSnapshotIntoRegistry(ctx, snap) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Looks up a swarm session by coordinator or worker `agentId`, falling back to on-demand SQLite hydration.
 */
export function ensureSessionHydratedByAgent(
  ctx: SwarmServiceContext,
  agentId: string
): SwarmSessionInternal | undefined {
  const existing = ctx.sessionByAgentId.get(agentId);
  if (existing) {
    return existing;
  }
  try {
    const snap = ctx.orchestrator.store.findSwarmSessionByAgentId(agentId);
    return snap ? hydrateSnapshotIntoRegistry(ctx, snap) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Hydrates and returns all swarm sessions belonging to `projectId` (preserving full topology).
 */
export function listHydratedProjectSwarms(
  ctx: SwarmServiceContext,
  projectId: string
): SwarmSessionSnapshot[] {
  try {
    const persisted = ctx.orchestrator.store.listProjectSwarmSessions(projectId);
    for (const snap of persisted) {
      hydrateSnapshotIntoRegistry(ctx, snap);
    }
  } catch {
    // Fall back to already-hydrated in-memory sessions.
  }

  const result: SwarmSessionInternal[] = [];
  for (const session of ctx.sessionsBySwarmId.values()) {
    if (session.projectId === projectId) {
      result.push(session);
    }
  }
  result.sort((a, b) => a.createdAt - b.createdAt || a.updatedAt - b.updatedAt);
  return result.map(cloneSnapshot);
}
