import {
  clampSwarmMaxWorkers,
  DEFAULT_SWARM_MAX_WORKERS,
  type SandboxedTool,
  type SwarmSessionSnapshot
} from '@fugue/protocol';
import { CrossProjectIsolationError } from '../orchestrator.js';
import { buildSwarmSystemPromptAddendum, cloneSnapshot } from './helpers.js';
import {
  emitSwarmSessionUpdated,
  ensureSessionHydratedByAgent,
  ensureSessionHydratedById,
  listHydratedProjectSwarms,
  persistSwarmSession,
  restorePersistedSwarms
} from './session-recovery.js';
import { buildSwarmTools } from './tools-factory.js';
import type {
  SwarmAutoResumeOptions,
  SwarmAutoResumeResult,
  SwarmEngineOptions,
  SwarmRunCompletionInfo,
  SwarmServiceContext,
  SwarmSessionInternal
} from './types.js';
import {
  autoResumeInterruptedSwarms,
  clearWatchdog,
  maybeScheduleWatchdog,
  shutdownAllSwarmSessions
} from './watchdog.js';
import {
  handleAgentRunCompleted,
  handleCleanupAgent,
  stopAllSwarmSession,
  updateSwarmSessionMetadata,
  updateSwarmWorkerModel
} from './worker-control.js';

/**
 * Clean-room Native Multi-Agent Swarm Engine for Fugue.
 *
 * Orchestrates dynamic heterogeneous workers (cross-provider models, optional Git
 * worktree isolation), a sequential `#seq` shared board with `@mention` routing,
 * reactive zero-token `swarm_wait_board` wakeups, a zero-token Node stall watchdog,
 * SQLite topology persistence & restart recovery, and an immediate `stopAll` brake.
 */
export class SwarmEngine {
  private readonly defaultMaxWorkers: number;
  private readonly getMaxWorkers?: () => number | undefined;
  private readonly ctx: SwarmServiceContext;
  private closed = false;

  constructor(options: SwarmEngineOptions) {
    this.defaultMaxWorkers = Math.max(1, options.defaultMaxWorkers ?? DEFAULT_SWARM_MAX_WORKERS);
    this.getMaxWorkers = options.getMaxWorkers;

    const sessionsBySwarmId = new Map<string, SwarmSessionInternal>();
    const sessionByCoordinatorId = new Map<string, SwarmSessionInternal>();
    const sessionByAgentId = new Map<string, SwarmSessionInternal>();
    const interruptedWorkerAgentsOnBoot = new Set<string>();

    this.ctx = {
      orchestrator: options.orchestrator,
      sessionHost: options.sessionHost,
      worktreeManager: options.worktreeManager,
      stallTimeoutMs: Math.max(0, options.stallTimeoutMs ?? 45_000),
      nowFn: options.now ?? Date.now,
      sessionsBySwarmId,
      sessionByCoordinatorId,
      sessionByAgentId,
      interruptedWorkerAgentsOnBoot,
      isClosed: () => this.closed,
      resolveMaxWorkers: () => this.resolveMaxWorkers(),
      persistSession: (session, snapshot) => persistSwarmSession(this.ctx, session, snapshot),
      emitSwarmUpdated: (session) => emitSwarmSessionUpdated(this.ctx, session),
      clearWatchdog: (session) => clearWatchdog(session),
      maybeScheduleWatchdog: (session) => maybeScheduleWatchdog(this.ctx, session)
    };

    this.restorePersistedSwarms();
  }

  resolveMaxWorkers(): number {
    if (this.getMaxWorkers) {
      const configured = this.getMaxWorkers();
      if (configured !== undefined) {
        return clampSwarmMaxWorkers(configured, DEFAULT_SWARM_MAX_WORKERS);
      }
      return clampSwarmMaxWorkers(this.defaultMaxWorkers, DEFAULT_SWARM_MAX_WORKERS);
    }
    return this.defaultMaxWorkers;
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    shutdownAllSwarmSessions(this.ctx);
  }

  /**
   * Hydrates all persisted swarm sessions and worker topologies from SQLite into memory,
   * reconciling any stale `'working'` workers cleanly to `'waiting'` (active) or `'stopped'`.
   */
  restorePersistedSwarms(): SwarmSessionSnapshot[] {
    return restorePersistedSwarms(this.ctx);
  }

  hasSwarmForAgent(agentId: string): boolean {
    const session = ensureSessionHydratedByAgent(this.ctx, agentId);
    return session !== undefined && session.status === 'active';
  }

  getActiveSwarmRoleForAgent(agentId: string): 'coordinator' | 'worker' | undefined {
    const session = ensureSessionHydratedByAgent(this.ctx, agentId);
    if (!session || session.status !== 'active') {
      return undefined;
    }
    return session.coordinatorAgentId === agentId ? 'coordinator' : 'worker';
  }

  getSessionForAgent(projectId: string, agentId: string): SwarmSessionSnapshot | null {
    const agent = this.ctx.orchestrator.store.getAgent(agentId);
    if (agent && agent.projectId !== projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: agent "${agentId}" belongs to project "${agent.projectId}", not "${projectId}".`
      );
    }
    const session = ensureSessionHydratedByAgent(this.ctx, agentId);
    if (!session) {
      return null;
    }
    if (session.projectId !== projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: swarm "${session.swarmId}" belongs to project "${session.projectId}", not "${projectId}".`
      );
    }
    return cloneSnapshot(session);
  }

  /**
   * Retrieves a swarm session snapshot by `swarmId` (or by `(projectId, agentId)`),
   * performing on-demand SQLite hydration when not yet cached in memory.
   */
  getSwarmSession(swarmId: string): SwarmSessionSnapshot | null;
  getSwarmSession(projectId: string, agentId: string): SwarmSessionSnapshot | null;
  getSwarmSession(swarmIdOrProjectId: string, agentId?: string): SwarmSessionSnapshot | null {
    if (agentId !== undefined) {
      return this.getSessionForAgent(swarmIdOrProjectId, agentId);
    }
    const session =
      ensureSessionHydratedById(this.ctx, swarmIdOrProjectId) ??
      ensureSessionHydratedByAgent(this.ctx, swarmIdOrProjectId);
    return session ? cloneSnapshot(session) : null;
  }

  /**
   * Lists all swarm sessions (including hydrated persisted topologies) for a project.
   */
  listProjectSwarms(projectId: string): SwarmSessionSnapshot[] {
    return listHydratedProjectSwarms(this.ctx, projectId);
  }

  /**
   * Updates swarm title/goal metadata and persists immediately to SQLite.
   */
  updateSwarmMetadata(
    swarmId: string,
    patch: { title?: string; goal?: string }
  ): SwarmSessionSnapshot | null {
    const session = ensureSessionHydratedById(this.ctx, swarmId);
    if (!session) {
      return null;
    }
    return updateSwarmSessionMetadata(this.ctx, session, patch);
  }

  /**
   * Switches a worker's model assignment and persists immediately to SQLite.
   */
  updateWorkerModel(
    swarmId: string,
    workerNameOrAgentId: string,
    modelId: string
  ): SwarmSessionSnapshot | null {
    const session = ensureSessionHydratedById(this.ctx, swarmId);
    if (!session) {
      return null;
    }
    return updateSwarmWorkerModel(this.ctx, session, workerNameOrAgentId, modelId);
  }

  /**
   * Returns a concise system-prompt addendum for Swarm coordinators or spawned workers,
   * or `undefined` when Swarm mode is not active for this agent.
   */
  getSwarmSystemPromptAddendum(
    projectId: string,
    agentId: string,
    swarmMode: boolean
  ): string | undefined {
    const session = ensureSessionHydratedByAgent(this.ctx, agentId);
    return buildSwarmSystemPromptAddendum({
      session,
      projectId,
      agentId,
      swarmMode,
      maxWorkers: this.resolveMaxWorkers()
    });
  }

  /**
   * Emergency brake: aborts the coordinator and every worker, cancels watchdog timers,
   * clears pending wakeups, marks the swarm `'stopped'`, persists, and broadcasts `swarm.updated`.
   */
  async stopAll(
    projectId: string,
    coordinatorOrMemberAgentId: string
  ): Promise<SwarmSessionSnapshot | null> {
    const agent = this.ctx.orchestrator.store.getAgent(coordinatorOrMemberAgentId);
    if (agent && agent.projectId !== projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: agent "${coordinatorOrMemberAgentId}" belongs to project "${agent.projectId}", not "${projectId}".`
      );
    }

    const session =
      this.ctx.sessionByCoordinatorId.get(coordinatorOrMemberAgentId) ??
      ensureSessionHydratedByAgent(this.ctx, coordinatorOrMemberAgentId);
    if (!session) {
      return null;
    }
    if (session.projectId !== projectId) {
      throw new CrossProjectIsolationError(
        `Cross-project isolation violation: swarm "${session.swarmId}" belongs to project "${session.projectId}", not "${projectId}".`
      );
    }

    return stopAllSwarmSession(this.ctx, session);
  }

  /**
   * Called by `AgentSessionHost` whenever any agent run finishes so SwarmEngine can
   * update worker live telemetry (tokensUsed, turnsCompleted, state) and arm the watchdog.
   */
  onAgentRunCompleted(info: SwarmRunCompletionInfo): void {
    handleAgentRunCompleted(this.ctx, info);
  }

  /**
   * Cleans up timers and persists stopped state when a coordinator or worker agent is deleted.
   */
  cleanupAgent(agentId: string): void {
    handleCleanupAgent(this.ctx, agentId);
  }

  /**
   * Returns the bound native `swarm_*` SandboxedTools for an agent.
   */
  buildSwarmToolsForAgent(
    projectId: string,
    agentId: string,
    options?: { isSwarmMode?: boolean; initialGoal?: string }
  ): SandboxedTool[] {
    return buildSwarmTools(this.ctx, projectId, agentId, options);
  }

  /**
   * Automatically resumes interrupted active Swarm sessions after an app update or daemon restart.
   */
  async autoResumeInterruptedSwarms(
    options?: SwarmAutoResumeOptions
  ): Promise<SwarmAutoResumeResult> {
    return autoResumeInterruptedSwarms(this.ctx, options);
  }
}
