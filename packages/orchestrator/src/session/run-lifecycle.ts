import { randomUUID } from 'node:crypto';
import {
  normalizeExecutionPermissionMode,
  type AgentInstanceSummary,
  type CanonicalMessage,
  type ExecutionPermissionPolicy,
  type ProjectWorkspace,
  type Tier0AnchorStore,
  type TraceRecorder
} from '@fugue/protocol';
import type { WorkspaceCheckpointManager } from '../checkpoint-manager.js';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { AdaptiveResourceGovernor } from '../resource-governor.js';
import type { SwarmEngine } from '../swarm-engine.js';
import { triggerQueuedWakeupRun } from './inbox-steerer.js';
import { flushPendingRemoteSyncMessagesIntoSession } from './message-merge.js';
import {
  prepareAndPrePersistUserTurn,
  recordRunFailureFallback,
  runPreTurnWorkspaceHooks
} from './run-preflight.js';
import {
  persistAgentSessionAllowRules,
  resolveEffectiveWorkspaceRoot
} from './session-state.js';
import type {
  ActiveRunState,
  AgentRunSummary,
  AgentSessionState,
  BridgedAgentEngineType,
  LaunchRunParams,
  NativeRun,
  RunContext,
  SessionSyncCollabResult
} from './types.js';

export interface RunLifecycleDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly anchors: Tier0AnchorStore;
  readonly trace: TraceRecorder;
  readonly resourceGovernor: AdaptiveResourceGovernor;
  readonly runPromises: Map<string, Promise<AgentRunSummary>>;
  readonly autoStartOnWakeup: boolean;
  readonly nowFn: () => number;
  readonly isClosed: () => boolean;
  readonly getPermissionPolicy?: () => ExecutionPermissionPolicy;
  readonly getCheckpointManager: () => WorkspaceCheckpointManager | undefined;
  readonly getSwarmEngine: () => SwarmEngine | undefined;
  readonly getOrCreateSession: (agentId: string) => AgentSessionState;
  readonly onRunError?: (
    err: unknown,
    context: { projectId: string; agentId: string; runId: string }
  ) => void;
  readonly prepareNativeRun: (
    context: RunContext,
    fallbackModelId?: string
  ) => Promise<NativeRun>;
  readonly executeNativeRun: (
    context: RunContext,
    nativeRun: NativeRun
  ) => Promise<AgentRunSummary>;
  readonly executeBridgeRun: (
    context: RunContext,
    engineType: BridgedAgentEngineType
  ) => Promise<AgentRunSummary>;
}

/**
 * Upgrade 3: Synchronizes dual-track collaboration context (static topology for cacheable
 * Segment 2 + volatile dynamic snapshot for non-cacheable Segment 4) and persists the
 * dynamic snapshot to `Tier0AnchorStore` (or clears stale snapshots for solo agents).
 */
export async function syncAgentCollabSnapshotForHost(
  orchestrator: LocalWorkspaceOrchestrator,
  anchors: Tier0AnchorStore,
  projectId: string,
  agentId: string
): Promise<SessionSyncCollabResult> {
  if (typeof orchestrator.buildSplitCollabContextForAgent === 'function') {
    const split = await orchestrator.buildSplitCollabContextForAgent(agentId);
    const dynamicOrStatic = split.dynamicSnapshot ?? split.staticTopology;
    if (dynamicOrStatic !== undefined) {
      await anchors.saveCollabGroupSnapshot?.(projectId, agentId, dynamicOrStatic);
      return {
        ...(split.groupId !== undefined ? { groupId: split.groupId } : {}),
        ...(split.dynamicSnapshot !== undefined
          ? { snapshot: split.dynamicSnapshot, dynamicSnapshot: split.dynamicSnapshot }
          : {}),
        ...(split.staticTopology !== undefined ? { staticTopology: split.staticTopology } : {})
      };
    }
    await anchors.clearCollabGroupSnapshot?.(projectId, agentId);
    return {};
  }

  const memberships = orchestrator.store.listActiveMembershipsForAgent(agentId);
  const snapshot = await orchestrator.buildGroupSnapshotForAgent(agentId);
  if (snapshot !== undefined) {
    await anchors.saveCollabGroupSnapshot?.(projectId, agentId, snapshot);
    const primaryGroupId = memberships[0]?.group.groupId;
    return {
      ...(primaryGroupId !== undefined ? { groupId: primaryGroupId } : {}),
      snapshot,
      dynamicSnapshot: snapshot
    };
  }

  await anchors.clearCollabGroupSnapshot?.(projectId, agentId);
  return {};
}

export function launchAgentRun(
  deps: RunLifecycleDeps,
  project: ProjectWorkspace,
  agent: AgentInstanceSummary,
  params: LaunchRunParams
): ActiveRunState {
  const session = deps.getOrCreateSession(agent.agentId);
  const runId = params.runId?.trim() || `run_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const controller = new AbortController();
  const resolvedPermMode =
    normalizeExecutionPermissionMode(params.permissionMode) ??
    normalizeExecutionPermissionMode(agent.permissionMode) ??
    deps.getPermissionPolicy?.().mode;

  const explicitReadPeerIds =
    params.referencedPeerAgentIds && params.referencedPeerAgentIds.length > 0
      ? new Set(params.referencedPeerAgentIds.map((id) => id.trim()).filter((id) => id.length > 0))
      : undefined;

  const activeState: ActiveRunState = {
    runId,
    projectId: project.projectId,
    controller,
    ...(resolvedPermMode !== undefined ? { permissionMode: resolvedPermMode } : {}),
    ...(explicitReadPeerIds && explicitReadPeerIds.size > 0 ? { explicitReadPeerIds } : {}),
    promise: Promise.resolve({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId,
      events: [],
      messages: [],
      finalLifecycleState: 'WAITING'
    })
  };

  // Register activeRun BEFORE pre-persisting the user turn into SQLite so Cloud Sync observers
  // (`isAgentRunActive`) immediately see the active run and never leak unconfirmed pre-persisted prompts.
  session.activeRun = activeState;
  let preflight: ReturnType<typeof prepareAndPrePersistUserTurn>;
  try {
    preflight = prepareAndPrePersistUserTurn({
      orchestrator: deps.orchestrator,
      project,
      agent,
      session,
      runId,
      launchParams: params,
      nowFn: deps.nowFn
    });
  } catch (err) {
    if (session.activeRun === activeState) {
      session.activeRun = undefined;
    }
    throw err;
  }
  const { priorCanonicalMessages, prePersistedUserMessageId, referencedPeers } = preflight;
  if (prePersistedUserMessageId) {
    activeState.prePersistedUserMessageId = prePersistedUserMessageId;
  }
  const releaseRunTrack = deps.resourceGovernor.trackRunStart();

  const promise = executeAgentRun(
    deps,
    project,
    agent,
    session,
    runId,
    controller,
    params,
    priorCanonicalMessages,
    prePersistedUserMessageId,
    referencedPeers
  ).finally(() => {
    flushPendingRemoteSyncMessagesIntoSession({
      orchestrator: deps.orchestrator,
      projectId: project.projectId,
      agentId: agent.agentId,
      session,
      runId,
      modelId: agent.modelId
    });
    persistAgentSessionAllowRules(deps.orchestrator, agent.agentId, session);
    releaseRunTrack();
    if (session.activeRun === activeState) {
      session.activeRun = undefined;
    }
    deps.runPromises.delete(runId);

    const wasSteering = Boolean(session.pendingSteeringFollowup);
    const steeringOpts = session.pendingSteeringOptions;
    const shouldDrainWakeup =
      !controller.signal.aborted &&
      (deps.autoStartOnWakeup || Boolean(session.pendingSwarmWakeup) || wasSteering) &&
      !deps.isClosed() &&
      session.inbox.length > 0;
    if (controller.signal.aborted) {
      session.pendingSteeringFollowup = false;
      session.pendingSteeringOptions = undefined;
    }
    if (shouldDrainWakeup) {
      session.pendingSwarmWakeup = false;
      session.pendingSteeringFollowup = false;
      session.pendingSteeringOptions = undefined;
      const latestAgent = deps.orchestrator.store.getAgent(agent.agentId);
      if (latestAgent && latestAgent.lifecycleState === 'WAITING') {
        triggerQueuedWakeupRun(
          {
            isClosed: deps.isClosed,
            launchRun: (p, a, lp) => launchAgentRun(deps, p, a, lp),
            onRunError: deps.onRunError
          },
          project,
          latestAgent,
          session,
          wasSteering
            ? {
                userMessageSource: 'user',
                ...(steeringOpts ?? {})
              }
            : undefined
        );
      }
    }

    const swarmEngine = deps.getSwarmEngine();
    if (swarmEngine) {
      swarmEngine.onAgentRunCompleted(
        activeState.swarmCompletion ?? {
          projectId: project.projectId,
          agentId: agent.agentId,
          runId,
          status: controller.signal.aborted ? 'aborted' : 'failed',
          tokensDelta: 0,
          turnsDelta: 0
        }
      );
    }
  });

  activeState.promise = promise;
  deps.runPromises.set(runId, promise);
  return activeState;
}

async function executeAgentRun(
  deps: RunLifecycleDeps,
  project: ProjectWorkspace,
  agent: AgentInstanceSummary,
  session: AgentSessionState,
  runId: string,
  controller: AbortController,
  params: LaunchRunParams,
  priorCanonicalMessages: CanonicalMessage[],
  prePersistedUserMessageId?: string,
  referencedPeers?: RunContext['referencedPeers']
): Promise<AgentRunSummary> {
  let groupId: string | undefined;
  let terminalEventRecorded = false;
  let context: RunContext | undefined;

  try {
    const collabInfo = await syncAgentCollabSnapshotForHost(
      deps.orchestrator,
      deps.anchors,
      project.projectId,
      agent.agentId
    );
    groupId = collabInfo.groupId;

    const effectiveWorkspaceRoot = resolveEffectiveWorkspaceRoot(project, agent);
    const swarmMode =
      params.swarmMode === true ||
      /^\/swarm(?:\s|$)/i.test(params.prompt) ||
      Boolean(deps.getSwarmEngine()?.hasSwarmForAgent(agent.agentId));
    const effectiveSource = params.userMessageSource ?? 'user';

    await runPreTurnWorkspaceHooks({
      orchestrator: deps.orchestrator,
      trace: deps.trace,
      checkpointManager: deps.getCheckpointManager(),
      project,
      agent,
      runId,
      groupId,
      effectiveSource,
      effectiveWorkspaceRoot,
      prePersistedUserMessageId,
      prompt: params.prompt,
      nowFn: deps.nowFn
    });

    context = {
      project,
      agent,
      session,
      runId,
      controller,
      params,
      ...(params.executionMode !== undefined ? { executionMode: params.executionMode } : {}),
      userMessageSource: effectiveSource,
      suppressUserMessageEvent:
        params.suppressUserMessageEvent === true || effectiveSource === 'system',
      ...(params.peerOrigin !== undefined ? { peerOrigin: params.peerOrigin } : {}),
      ...(referencedPeers !== undefined ? { referencedPeers } : {}),
      userMessageRecorded: false,
      priorCanonicalMessages,
      ...(prePersistedUserMessageId !== undefined ? { prePersistedUserMessageId } : {}),
      swarmMode,
      effectiveWorkspaceRoot,
      ...(groupId !== undefined ? { groupId } : {}),
      ...(collabInfo.staticTopology !== undefined
        ? { collabStaticTopology: collabInfo.staticTopology }
        : {}),
      ...(collabInfo.dynamicSnapshot !== undefined
        ? { collabGroupSnapshot: collabInfo.dynamicSnapshot }
        : collabInfo.snapshot !== undefined
          ? { collabGroupSnapshot: collabInfo.snapshot }
          : {})
    };

    const summary =
      agent.engineType !== 'native'
        ? await deps.executeBridgeRun(context, agent.engineType)
        : await deps.executeNativeRun(context, await deps.prepareNativeRun(context));
    terminalEventRecorded = summary.events.some(
      (ev) => ev.payload.type === 'run.finished' || ev.payload.type === 'run.paused'
    );
    return summary;
  } catch (err) {
    if (!terminalEventRecorded) {
      await recordRunFailureFallback({
        orchestrator: deps.orchestrator,
        trace: deps.trace,
        project,
        agent,
        session,
        runId,
        groupId,
        controller,
        launchParams: params,
        context,
        priorCanonicalMessages,
        prePersistedUserMessageId,
        err,
        nowFn: deps.nowFn
      });
    }
    throw err;
  }
}
