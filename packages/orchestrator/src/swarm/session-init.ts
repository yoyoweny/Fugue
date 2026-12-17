import { randomUUID } from 'node:crypto';
import type { CollabGroupMember } from '@fugue/protocol';
import {
  CrossProjectIsolationError,
  OrchestratorNotFoundError,
  OrchestratorValidationError
} from '../orchestrator.js';
import { ensureSessionHydratedByAgent } from './session-recovery.js';
import type { SwarmServiceContext, SwarmSessionInternal } from './types.js';

export async function syncCollabGroupMembers(
  ctx: SwarmServiceContext,
  session: SwarmSessionInternal
): Promise<void> {
  const members: Array<
    Pick<CollabGroupMember, 'agentId' | 'memberAlias' | 'roleDirective' | 'focusScope'>
  > = [
    {
      agentId: session.coordinatorAgentId,
      memberAlias: 'coordinator',
      roleDirective: 'Swarm Coordinator responsible for task decomposition, review, and synthesis.'
    }
  ];
  for (const worker of session.workersByName.values()) {
    members.push({
      agentId: worker.agentId,
      memberAlias: worker.name,
      roleDirective: worker.roleDirective
    });
  }

  await ctx.orchestrator.formOrUpdateCollabGroup({
    groupId: session.groupId,
    projectId: session.projectId,
    name: `${session.title} (${session.swarmId.slice(-6)})`,
    sharedGoal: session.goal,
    leadAgentId: session.coordinatorAgentId,
    status: session.status === 'active' ? 'active' : 'archived',
    members
  });
}

export async function ensureActiveSessionForCoordinator(
  ctx: SwarmServiceContext,
  params: {
    projectId: string;
    coordinatorAgentId: string;
    title?: string;
    goal?: string;
  }
): Promise<SwarmSessionInternal> {
  const existing =
    ctx.sessionByCoordinatorId.get(params.coordinatorAgentId) ??
    ensureSessionHydratedByAgent(ctx, params.coordinatorAgentId);
  if (
    existing &&
    existing.projectId === params.projectId &&
    existing.coordinatorAgentId === params.coordinatorAgentId
  ) {
    if (existing.status === 'stopped' && existing.stoppedWhileCoordinatorRunning) {
      throw new OrchestratorValidationError(
        `Swarm "${existing.swarmId}" was stopped; late worker admission is closed.`
      );
    }
    if (existing.status === 'active') {
      let metadataChanged = false;
      if (params.title && params.title !== existing.title) {
        existing.title = params.title;
        metadataChanged = true;
      }
      if (params.goal && params.goal !== existing.goal) {
        existing.goal = params.goal;
        metadataChanged = true;
      }
      if (metadataChanged) {
        existing.updatedAt = ctx.nowFn();
        ctx.persistSession(existing);
      }
      return existing;
    }
  }

  const coordinator = ctx.orchestrator.store.getAgent(params.coordinatorAgentId);
  if (!coordinator) {
    throw new OrchestratorNotFoundError(
      `Coordinator agent not found: ${params.coordinatorAgentId}`
    );
  }
  if (coordinator.projectId !== params.projectId) {
    throw new CrossProjectIsolationError(
      `Cross-project isolation violation: coordinator "${params.coordinatorAgentId}" belongs to project "${coordinator.projectId}", not "${params.projectId}".`
    );
  }

  const now = ctx.nowFn();
  const swarmId = `swarm_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const title = params.title?.trim() || `${coordinator.displayName} Swarm`;
  const goal = params.goal?.trim() || `Coordinate parallel workers for ${title}`;

  const group = await ctx.orchestrator.formOrUpdateCollabGroup({
    projectId: params.projectId,
    name: `${title} (${swarmId.slice(-6)})`,
    sharedGoal: goal,
    leadAgentId: coordinator.agentId,
    status: 'active',
    members: [
      {
        agentId: coordinator.agentId,
        memberAlias: 'coordinator',
        roleDirective: 'Swarm Coordinator responsible for task decomposition, review, and synthesis.'
      }
    ]
  });

  const session: SwarmSessionInternal = {
    swarmId,
    groupId: group.groupId,
    projectId: params.projectId,
    coordinatorAgentId: coordinator.agentId,
    title,
    goal,
    status: 'active',
    stopGeneration: 0,
    stoppedWhileCoordinatorRunning: false,
    maxWorkers: ctx.resolveMaxWorkers(),
    workersByName: new Map(),
    workersByAgentId: new Map(),
    boardMessages: [],
    waiters: new Map(),
    watchdogLastNudgedSeq: -1,
    createdAt: now,
    updatedAt: now
  };

  ctx.sessionsBySwarmId.set(swarmId, session);
  ctx.sessionByCoordinatorId.set(coordinator.agentId, session);
  ctx.sessionByAgentId.set(coordinator.agentId, session);
  ctx.persistSession(session);
  return session;
}

export async function requireOrInitSessionForPost(
  ctx: SwarmServiceContext,
  projectId: string,
  agentId: string,
  initialGoal?: string
): Promise<SwarmSessionInternal> {
  const existing = ensureSessionHydratedByAgent(ctx, agentId);
  if (existing && existing.projectId === projectId) {
    return existing;
  }
  return ensureActiveSessionForCoordinator(ctx, {
    projectId,
    coordinatorAgentId: agentId,
    ...(initialGoal ? { goal: initialGoal } : {})
  });
}
