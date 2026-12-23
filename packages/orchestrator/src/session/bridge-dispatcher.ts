import type { RuntimeKernelOptions } from '@fugue/core';
import type {
  AgentEngineType, AgentInstanceSummary, AnchoredStateCard, CanonicalMessage, EventEnvelope,
  ExecutionPermissionPolicy, GeneralUserPreferences, ReasoningEffortLevel,
  Tier0AnchorStore, TraceRecorder
} from '@fugue/protocol';
import type { InteractionRegistry } from '../interaction-registry.js';
import type { AcpMemoryMountPlan } from '../mcp-memory/index.js';
import {
  OrchestratorNotFoundError, OrchestratorValidationError, type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import type { CrossProjectPeerAccessRequest } from '../peer-tools.js';
import {
  classifyBridgeFailure, createBridgeTranscriptAccumulator, finalizeBridgeSessionTranscript,
  hasSubstantiveBridgeAssistantOutput, persistBridgeTurnHandleState, planBridgeHandoffAndSessionHint,
  recordBridgeTranscriptEvent, resolveBridgeHandoffSummary, streamBridgePrompt,
  type BridgeTerminalStatus, type PlannedBridgeDispatch
} from './bridge-helpers.js';
import type { SessionBridgeRegistry } from './bridge-registry.js';
import { updateDeterministicStateCard } from './deterministic-state-card.js';
import { prePersistPendingSteeredInbox } from './inbox-steerer.js';
import { createSessionApprovalHandler } from './interaction-bridge.js';
import { buildUserContentBlocksForHost, cloneCanonicalMessages } from './message-helpers.js';
import type {
  AgentRunSummary,
  AgentSessionState,
  BridgeFailure,
  BridgedAgentEngineType,
  NativeRun,
  RunContext
} from './types.js';

export interface BridgeDispatcherDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly bridges: SessionBridgeRegistry;
  readonly anchors: Tier0AnchorStore;
  readonly trace: TraceRecorder;
  readonly interactions: InteractionRegistry;
  readonly pendingDirectoryScopes: Map<string, string>;
  readonly enableBridgeFallbackToNative: boolean;
  readonly kernelOptions?: Omit<RuntimeKernelOptions, 'approvalHandler'>;
  readonly nowFn: () => number;
  readonly getPermissionPolicy?: () => ExecutionPermissionPolicy;
  readonly getGeneralPreferences?: () => GeneralUserPreferences;
  readonly getOrCreateSession: (agentId: string) => AgentSessionState;
  readonly resolveEffectiveReasoningEffort: (
    agent: AgentInstanceSummary,
    overrideEffort?: ReasoningEffortLevel
  ) => ReasoningEffortLevel | undefined;
  readonly prepareNativeRun: (
    context: RunContext,
    fallbackModelId?: string
  ) => Promise<NativeRun>;
  readonly executeNativeRun: (
    context: RunContext,
    nativeRun: NativeRun
  ) => Promise<AgentRunSummary>;
  readonly planMemoryMcpMount?: (params: {
    projectId: string; agentId: string; engineType: BridgedAgentEngineType;
    workspaceRoot: string; shareCrossEngineMemory: boolean;
  }) => Promise<AcpMemoryMountPlan>;
  readonly sanitizeHandoffInputs?: (params: {
    projectId: string; agentId: string; engineType: BridgedAgentEngineType;
    workspaceRoot: string; messages: readonly CanonicalMessage[]; stateCard?: AnchoredStateCard;
  }) => Promise<{ messages: CanonicalMessage[]; stateCard?: AnchoredStateCard }>;
  readonly getAgentMessages?: (agentId: string) => CanonicalMessage[];
  readonly ensureCrossProjectPeerAccess?: (
    req: CrossProjectPeerAccessRequest
  ) => Promise<{ allowed: boolean; reason?: string }>;
  readonly evictBridgeSessions?: (
    agentId: string,
    engineType?: BridgedAgentEngineType
  ) => Promise<void>;
}

async function prepareBridgeFallback(
  deps: BridgeDispatcherDeps,
  context: RunContext,
  engine: BridgedAgentEngineType,
  failure: BridgeFailure,
  hasAssistantText: boolean
): Promise<NativeRun | undefined> {
  if (context.controller.signal.aborted || failure.reason === 'error') return undefined;
  if (failure.reason === 'quota_exhausted') {
    deps.bridges.markQuotaExhausted(engine);
  }
  if (!deps.enableBridgeFallbackToNative || hasAssistantText) return undefined;
  try {
    const preferredFallback = deps.bridges.resolveBridgeFallbackModelId(engine);
    return await deps.prepareNativeRun(context, preferredFallback);
  } catch {
    return undefined;
  }
}

export async function executeBridgeRun(
  deps: BridgeDispatcherDeps,
  context: RunContext,
  engineType: BridgedAgentEngineType
): Promise<AgentRunSummary> {
  const { project, agent, session, runId, controller, params, effectiveWorkspaceRoot, groupId } =
    context;
  const bridge = deps.bridges.get(engineType);
  const scope = { projectId: project.projectId, agentId: agent.agentId, runId, groupId };
  const recordedEvents: EventEnvelope[] = [];
  const record = async (
    payload: EventEnvelope['payload'],
    timestamp?: number,
    eventGroup = groupId
  ) => {
    const event = deps.orchestrator.recordEvent({
      ...scope,
      groupId: eventGroup,
      payload,
      timestamp
    });
    recordedEvents.push(event);
    await deps.trace.appendEvent(event);
  };

  let endedPaused = false;
  let nativeCompleted = false;
  let finished = false;
  let bridgeFinalStatus: 'completed' | 'aborted' | 'failed' = 'completed';
  let bridgeTokensDelta = 0;
  let transcriptFinalized = false;
  let shouldEvictWarmSession = false;
  let droppedPostAbortFrame = false;
  let bridgeConfirmedAborted = false;
  let finalizedPreviousEngine: AgentEngineType | undefined;
  let plannedDispatch: PlannedBridgeDispatch | undefined;
  const transcript = createBridgeTranscriptAccumulator();
  let retry: { native: NativeRun; failure: BridgeFailure } | undefined;
  const emittedBridgeApprovalResolutions = new Set<string>();
  const baseTurn =
    context.priorCanonicalMessages.reduce((max, msg) => Math.max(max, msg.turnIndex), 0) + 1;
  const userMessageId =
    context.prePersistedUserMessageId ||
    params.clientMessageId?.trim() ||
    `${runId}_msg_user_${baseTurn}`;
  const userMessage: CanonicalMessage = {
    id: userMessageId,
    role: 'user',
    turnIndex: baseTurn,
    blocks: buildUserContentBlocksForHost(params.prompt, params.attachments, params.fileAttachments),
    createdAt: deps.nowFn(),
    ...(context.peerOrigin !== undefined ? { peerOrigin: context.peerOrigin } : {}),
    ...(context.referencedPeers && context.referencedPeers.length > 0
      ? { referencedPeers: context.referencedPeers.map((p) => ({ ...p })) }
      : {})
  };

  const ensureUserMessageRecorded = async (): Promise<void> => {
    if (context.userMessageRecorded) return;
    context.userMessageRecorded = true;
    if (context.suppressUserMessageEvent) return;
    await record({
      type: 'message.user',
      messageId: userMessage.id,
      turn: baseTurn,
      text: params.prompt,
      source: context.userMessageSource === 'wakeup' ? 'wakeup' : 'user',
      ...(context.peerOrigin !== undefined ? { peerOrigin: context.peerOrigin } : {}),
      ...(context.referencedPeers && context.referencedPeers.length > 0
        ? { referencedPeers: context.referencedPeers.map((p) => ({ ...p })) }
        : {}),
      ...(params.attachments && params.attachments.length > 0
        ? { attachments: params.attachments.map((a) => ({ ...a })) }
        : {}),
      ...(params.fileAttachments && params.fileAttachments.length > 0
        ? { fileAttachments: params.fileAttachments.map((f) => ({ ...f })) }
        : {})
    });
  };

  await deps.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
  const finalizeTranscriptOnce = (terminalStatus: BridgeTerminalStatus): void => {
    if (transcriptFinalized) return;
    transcriptFinalized = true;
    const handoffSummary = plannedDispatch ? resolveBridgeHandoffSummary(plannedDispatch) : undefined;
    const effectiveModelId = plannedDispatch?.observedState.currentModelId;
    const finalized = finalizeBridgeSessionTranscript({
      orchestrator: deps.orchestrator, context, engineType, baseTurn, userMessage, transcript,
      ...(deps.kernelOptions?.artifactDir !== undefined ? { artifactDir: deps.kernelOptions.artifactDir } : {}),
      ...(handoffSummary !== undefined ? { handoffSummary } : {}),
      ...(effectiveModelId !== undefined ? { effectiveModelId } : {}),
      terminalStatus, nativeCompleted, bridgeTokensDelta, nowFn: deps.nowFn
    });
    finalizedPreviousEngine = finalized.previousEngineType;
    if (plannedDispatch && !nativeCompleted) {
      const persistedHandle = persistBridgeTurnHandleState({
        orchestrator: deps.orchestrator, context, engineType, baseTurn, planned: plannedDispatch,
        terminalStatus, transcriptPersisted: finalized.persisted,
        abortedCleanly: bridgeConfirmedAborted && !droppedPostAbortFrame, nowFn: deps.nowFn
      });
      if (persistedHandle.invalidatedHandle) shouldEvictWarmSession = true;
    }
  };
  let bridgeStateCardPersisted = false;
  const persistBridgeStateCardOnce = async (): Promise<void> => {
    const shareCrossEngineMemory = deps.getGeneralPreferences?.().shareCrossEngineMemory !== false;
    if (bridgeStateCardPersisted || !shareCrossEngineMemory || session.messages.length === 0) return;
    bridgeStateCardPersisted = true;
    const activePlan = deps.orchestrator.store.getAgentPlan(agent.agentId);
    const stateCardModelId = plannedDispatch?.observedState.currentModelId ?? agent.modelId;
    await updateDeterministicStateCard({
      projectId: project.projectId, agentId: agent.agentId, workspaceRoot: effectiveWorkspaceRoot,
      messages: session.messages, anchors: deps.anchors,
      ...(activePlan !== undefined ? { activePlan } : {}),
      currentEngineType: engineType,
      ...(finalizedPreviousEngine !== undefined ? { previousEngineType: finalizedPreviousEngine } : {}),
      ...(stateCardModelId ? { currentModelId: stateCardModelId } : {}),
      now: deps.nowFn()
    }).catch(() => {});
  };

  try {
    if (deps.enableBridgeFallbackToNative && !controller.signal.aborted) {
      const failure = await deps.bridges.bridgePreflight(engineType, bridge, controller.signal);
      if (failure) {
        const native = await prepareBridgeFallback(deps, context, engineType, failure, false);
        if (native) retry = { native, failure };
      }
    }

    if (!retry && !controller.signal.aborted) {
      if (!bridge) {
        throw new OrchestratorValidationError(
          `Local engine "${engineType}" is not enabled on this device. Enable it in Settings or switch to another engine.`
        );
      }
      session.messages.push(userMessage);
      const bridgeApprovalHandler = createSessionApprovalHandler(
        {
          orchestrator: deps.orchestrator,
          interactions: deps.interactions,
          pendingDirectoryScopes: deps.pendingDirectoryScopes,
          getOrCreateSession: deps.getOrCreateSession
        },
        controller.signal,
        effectiveWorkspaceRoot
      );
      plannedDispatch = await planBridgeHandoffAndSessionHint({
        orchestrator: deps.orchestrator, bridges: deps.bridges, bridge, engineType, context, scope,
        effectiveReasoningEffort: deps.resolveEffectiveReasoningEffort(agent, params.reasoningEffort),
        getPermissionPolicy: deps.getPermissionPolicy, getGeneralPreferences: deps.getGeneralPreferences,
        loadStateCard: (pId, aId) => deps.anchors.loadStateCard?.(pId, aId) ?? Promise.resolve(undefined),
        approvalHandler: bridgeApprovalHandler,
        ...(deps.planMemoryMcpMount !== undefined ? { planMemoryMcpMount: deps.planMemoryMcpMount } : {}),
        ...(deps.sanitizeHandoffInputs !== undefined ? { sanitizeHandoffInputs: deps.sanitizeHandoffInputs } : {}),
        ...(deps.getAgentMessages !== undefined ? { getAgentMessages: deps.getAgentMessages } : {}),
        ...(deps.ensureCrossProjectPeerAccess !== undefined
          ? { ensureCrossProjectPeerAccess: deps.ensureCrossProjectPeerAccess }
          : {})
      });

      for await (const env of streamBridgePrompt(bridge, plannedDispatch.dispatchParams)) {
        const abortedFrame =
          !('error' in env) &&
          env.payload.type === 'run.finished' &&
          env.payload.status === 'aborted';
        if (abortedFrame) bridgeConfirmedAborted = true;
        if (controller.signal.aborted && !abortedFrame) {
          droppedPostAbortFrame = true;
          if (!('error' in env) && engineType.startsWith('acp:')) continue;
          break;
        }
        const failure =
          'error' in env
            ? classifyBridgeFailure(env.error instanceof Error ? env.error.message : String(env.error))
            : env.payload.type === 'run.finished' && env.payload.status === 'failed'
              ? classifyBridgeFailure(env.payload.error ?? '')
              : undefined;
        if (failure) {
          const native = await prepareBridgeFallback(
            deps, context, engineType, failure, hasSubstantiveBridgeAssistantOutput(transcript)
          );
          if (controller.signal.aborted) break;
          if (native) { retry = { native, failure }; break; }
        }
        if ('error' in env) throw env.error;

        const payload = env.payload;
        if (payload.type !== 'run.started') {
          await ensureUserMessageRecorded();
        }

        recordBridgeTranscriptEvent(transcript, payload);
        let persistedPayload: EventEnvelope['payload'] = payload;
        if (payload.type === 'tool.finished' && (payload.fullOutput !== undefined || payload.fileDiffs !== undefined)) {
          const { fullOutput: _full, fileDiffs: _diffs, ...bounded } = payload;
          persistedPayload = bounded;
        } else if (payload.type === 'run.finished' && payload.status === 'failed' && payload.error) {
          persistedPayload = { ...payload, error: classifyBridgeFailure(payload.error).detail };
        }
        if (payload.type === 'tool.approval_required') {
          deps.interactions.ensurePendingApprovalEntry(
            {
              projectId: env.projectId, agentId: env.agentId, runId: env.runId,
              callId: payload.callId, toolName: payload.toolName, args: payload.args
            },
            controller.signal
          );
          await deps.orchestrator.updateAgentLifecycleState(agent.agentId, 'AWAITING_APPROVAL');
        } else if (payload.type === 'tool.approval_resolved') {
          emittedBridgeApprovalResolutions.add(payload.callId);
          await deps.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
        } else if (payload.type === 'plan.updated') {
          try { deps.orchestrator.store.upsertAgentPlan(project.projectId, payload.plan); } catch { /* best-effort */ }
        } else if (payload.type === 'tool.started' || payload.type === 'turn.llm_request') {
          await deps.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');
        } else if (payload.type === 'run.paused') {
          endedPaused = true;
          finalizeTranscriptOnce('paused');
          await deps.orchestrator.updateAgentLifecycleState(agent.agentId, 'PAUSED');
        } else if (payload.type === 'run.finished') {
          finished = true;
          bridgeFinalStatus = payload.status;
          bridgeTokensDelta =
            payload.totalUsage.inputTokens + payload.totalUsage.cacheReadTokens +
            payload.totalUsage.cacheWriteTokens + payload.totalUsage.outputTokens;
          // Persist canonical transcript & StateCard BEFORE emitting `run.finished` so Cloud Sync observers never race.
          finalizeTranscriptOnce(payload.status);
          if (payload.status === 'completed') {
            await persistBridgeStateCardOnce();
            if (
              prePersistPendingSteeredInbox({
                orchestrator: deps.orchestrator,
                projectId: project.projectId,
                agentId: agent.agentId,
                runId,
                modelId: agent.modelId,
                session
              })
            ) {
              persistedPayload = { ...payload, hasPendingSteer: true };
            }
          }
        }
        await record(persistedPayload, env.timestamp, env.groupId);
        if (payload.type === 'run.finished') break;
      }
    }

    if (!finished && !endedPaused && controller.signal.aborted) {
      retry = undefined;
      endedPaused = false;
      bridgeFinalStatus = 'aborted';
      if (recordedEvents.length > 0) await ensureUserMessageRecorded();
      finalizeTranscriptOnce('aborted');
      await record({
        type: 'run.finished',
        status: 'aborted',
        totalUsage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }
      });
    } else if (!finished && !endedPaused && !retry) {
      // Unexpected bridge stream EOF without a terminal `run.finished` or `run.paused`.
      bridgeFinalStatus = 'failed';
      if (recordedEvents.length > 0) await ensureUserMessageRecorded();
      finalizeTranscriptOnce('failed');
      await record({
        type: 'run.finished',
        status: 'failed',
        totalUsage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
        error: `Local agent (${engineType}) stream ended unexpectedly without a terminal completion event.`
      });
    }
    if (retry) {
      if (plannedDispatch) {
        const { invalidatedHandle } = persistBridgeTurnHandleState({
          orchestrator: deps.orchestrator, context, engineType, baseTurn, planned: plannedDispatch,
          terminalStatus: 'failed', transcriptPersisted: false, abortedCleanly: false, nowFn: deps.nowFn
        });
        if (invalidatedHandle) {
          await deps.evictBridgeSessions?.(agent.agentId, engineType).catch(() => {});
          await bridge?.evictSession?.(agent.agentId).catch(() => {});
        }
      }
      const nativeRunId = recordedEvents.length ? `${runId}_fallback` : runId;
      if (session.activeRun) session.activeRun.nativeRunId = nativeRunId;
      await record({
        type: 'bridge.fallback',
        fromEngine: engineType,
        toModelId: retry.native.model.id,
        ...retry.failure
      });
      if (session.messages.at(-1) === userMessage) session.messages.pop();
      const nativeContext: RunContext = { ...context, runId: nativeRunId };
      try {
        const result = await deps.executeNativeRun(nativeContext, retry.native);
        nativeCompleted = true;
        return { ...result, runId, events: [...recordedEvents, ...result.events] };
      } finally {
        if (nativeContext.userMessageRecorded) context.userMessageRecorded = true;
      }
    }
  } finally {
    await deps.interactions.cleanupPendingApprovalsForRun(
      project.projectId, agent.agentId, runId, groupId, emittedBridgeApprovalResolutions
    );
    if (!retry) {
      const effectiveTerminalStatus: BridgeTerminalStatus = endedPaused
        ? 'paused'
        : finished
          ? bridgeFinalStatus
          : controller.signal.aborted
            ? 'aborted'
            : 'failed';
      finalizeTranscriptOnce(effectiveTerminalStatus);
      if (shouldEvictWarmSession) {
        await deps.evictBridgeSessions?.(agent.agentId, engineType).catch(() => {});
        await bridge?.evictSession?.(agent.agentId).catch(() => {});
      }
      if (effectiveTerminalStatus === 'completed') {
        await persistBridgeStateCardOnce();
      }
    }
    if (!endedPaused && !nativeCompleted) {
      await deps.orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING').catch((err) => {
        if (!(err instanceof OrchestratorNotFoundError)) throw err;
      });
    }
  }

  return {
    ...scope,
    events: recordedEvents,
    messages: cloneCanonicalMessages(session.messages),
    finalLifecycleState: endedPaused ? 'PAUSED' : 'WAITING'
  };
}
