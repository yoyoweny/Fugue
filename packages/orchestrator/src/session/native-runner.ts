import {
  SessionProjectionCache,
  type AgentRunInput,
  type AgentRuntime,
  type ApprovalDecision,
  type DynamicTokenEstimator,
  type RuntimeKernelOptions
} from '@fugue/core';
import type { TemporalKnowledgeEngine } from '@fugue/knowledge';
import type {
  AccessClearanceTier,
  AgentInstanceSummary,
  AgentLifecycleState,
  ExecutionPermissionPolicy,
  GeneralUserPreferences,
  InboxMessageDrainer,
  ModelProfile,
  ModelProviderAdapter,
  PostToolVerificationHook,
  ProjectWorkspace,
  ReasoningEffortLevel,
  SandboxedTool,
  Tier0AnchorStore,
  TraceRecorder
} from '@fugue/protocol';
import type { InMemoryFileLeaseCoordinator } from '../file-lease.js';
import type { InteractionRegistry } from '../interaction-registry.js';
import { OrchestratorNotFoundError, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { SkillsManager } from '../skills-manager.js';
import type { SwarmEngine } from '../swarm-engine.js';
import {
  refreshKnownDocClearances,
  sanitizeMessagesForModelClearance
} from './clearance-guard.js';
import { updateDeterministicStateCard } from './deterministic-state-card.js';
import { cloneCanonicalMessages } from './message-helpers.js';
import {
  flushPendingRemoteSyncMessagesIntoSession,
  persistMessagesPreservingPendingRemoteSync
} from './message-merge.js';
import {
  detectProviderAuthHttpStatus,
  reconcileReasoningEffortForModel
} from './model-helpers.js';
import {
  buildNativeSystemPromptConfig,
  prepareNativeRun,
  resolveEffectivePermissionPolicy,
  resolveNativeRuntime
} from './native-prep.js';
import { consumeNativeRuntimeEvents, createIncrementalMessageUpdater } from './part-emitter.js';
import { resolveReferencedPeerAgents, toReferencedPeerSnapshots } from './peer-context-injection.js';
import { persistAgentSessionAllowRules } from './session-state.js';
import type {
  AgentRunSummary,
  AgentRuntimeFactory,
  AgentSessionState,
  NativeRun,
  ProviderAuthErrorContext,
  ProviderResolver,
  RunContext
} from './types.js';

export { prepareNativeRun, resolveNativeRuntime };

export interface NativeRunnerDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly fileLease: InMemoryFileLeaseCoordinator;
  readonly anchors: Tier0AnchorStore;
  readonly trace: TraceRecorder;
  readonly interactions: InteractionRegistry;
  readonly pendingDirectoryScopes: Map<string, string>;
  readonly preRegisteredApprovals: Map<string, Promise<ApprovalDecision>>;
  readonly knowledge?: TemporalKnowledgeEngine;
  readonly provider?: ModelProviderAdapter | ProviderResolver;
  readonly staticRuntime?: AgentRuntime;
  readonly runtimeFactory?: AgentRuntimeFactory;
  readonly verificationHooks?: PostToolVerificationHook[];
  readonly kernelOptions?: Omit<RuntimeKernelOptions, 'approvalHandler'>;
  readonly getPermissionPolicy?: () => ExecutionPermissionPolicy;
  readonly getGeneralPreferences?: () => GeneralUserPreferences;
  readonly getSkillsManager: () => SkillsManager | undefined;
  readonly getSwarmEngine: () => SwarmEngine | undefined;
  readonly onProviderAuthError?: (context: ProviderAuthErrorContext) => void | Promise<void>;
  readonly nowFn: () => number;
  readonly getOrCreateSession: (agentId: string) => AgentSessionState;
  readonly getTokenEstimatorForModel: (modelId: string) => DynamicTokenEstimator;
  readonly resolveModel: (
    agent: AgentInstanceSummary,
    fallbackModelId?: string
  ) => Promise<ModelProfile>;
  readonly resolveAllowedTiers: (
    projectId: string,
    agentId: string,
    model: ModelProfile
  ) => AccessClearanceTier[];
  readonly resolveEffectiveReasoningEffort: (
    agent: AgentInstanceSummary,
    overrideEffort?: ReasoningEffortLevel
  ) => ReasoningEffortLevel | undefined;
  readonly buildToolsForAgent: (
    project: ProjectWorkspace,
    agent: AgentInstanceSummary,
    model: ModelProfile,
    allowedTiers: AccessClearanceTier[],
    swarmContext?: { swarmMode: boolean; initialGoal?: string }
  ) => Promise<SandboxedTool[]>;
}

export async function executeNativeRun(
  deps: NativeRunnerDeps,
  context: RunContext,
  { runtime, model, allowedTiers }: NativeRun
): Promise<AgentRunSummary> {
  const {
    project,
    agent,
    session,
    runId,
    controller,
    params,
    effectiveWorkspaceRoot,
    groupId,
    collabStaticTopology,
    collabGroupSnapshot
  } = context;

  const drainInboxMessages: InboxMessageDrainer = async () => {
    if (session.inbox.length === 0) return [];
    session.pendingSteeringFollowup = false;
    session.pendingSteeringOptions = undefined;
    return session.inbox.splice(0, session.inbox.length);
  };

  const effectiveReasoningEffort = reconcileReasoningEffortForModel(
    deps.resolveEffectiveReasoningEffort(agent, params.reasoningEffort),
    model
  );
  const effectivePermissionPolicy = resolveEffectivePermissionPolicy({
    getPermissionPolicy: deps.getPermissionPolicy,
    paramMode: params.permissionMode,
    agentMode: agent.permissionMode
  });
  const { runMode, customInstructions, systemPromptOverride } = await buildNativeSystemPromptConfig({
    context,
    kernelOptions: deps.kernelOptions,
    getGeneralPreferences: deps.getGeneralPreferences,
    skillsManager: deps.getSkillsManager(),
    swarmEngine: deps.getSwarmEngine()
  });

  await refreshKnownDocClearances(deps.knowledge, project.projectId, session);
  const shareCrossEngineMemory = deps.getGeneralPreferences?.().shareCrossEngineMemory !== false;
  const priorCanonical = context.priorCanonicalMessages;
  const foreignTurnIndices = new Set<number>();
  if (!shareCrossEngineMemory) {
    for (const msg of priorCanonical) {
      const origin = msg.originEngineType;
      if (origin && origin !== 'native' && origin !== 'direct') {
        foreignTurnIndices.add(msg.turnIndex);
      }
    }
  }
  const priorLen = priorCanonical.length;
  const maxPriorTurn = priorCanonical.reduce((max, msg) => Math.max(max, msg.turnIndex), 0);
  const sanitizedPriorMessages =
    priorCanonical.length > 0
      ? sanitizeMessagesForModelClearance({
          messages: priorCanonical,
          allowedTiers,
          activeModelId: model.id,
          docClearances: session.observedDocClearance,
          lineageClearances: session.observedLineageClearance
        }).messages
      : [];
  const outboundPriorMessages =
    !shareCrossEngineMemory && foreignTurnIndices.size > 0
      ? sanitizedPriorMessages.filter((msg) => !foreignTurnIndices.has(msg.turnIndex))
      : sanitizedPriorMessages;

  const allowPeerCollab = deps.getGeneralPreferences?.().allowPeerAgentCollaboration !== false;
  const resolvedPeerEntities = resolveReferencedPeerAgents({
    orchestrator: deps.orchestrator,
    projectId: project.projectId,
    callerAgentId: agent.agentId,
    prompt: params.prompt,
    ...(params.referencedPeerAgentIds !== undefined
      ? { referencedPeerAgentIds: params.referencedPeerAgentIds }
      : {})
  });
  const resolvedReferencedPeers =
    resolvedPeerEntities.length > 0
      ? toReferencedPeerSnapshots(resolvedPeerEntities, deps.orchestrator)
      : (context.referencedPeers ?? []);
  if (resolvedReferencedPeers.length > 0) {
    context.referencedPeers = resolvedReferencedPeers;
  }
  const effectiveUserPrompt =
    params.prompt.trim().length > 0 || resolvedReferencedPeers.length === 0
      ? params.prompt
      : resolvedReferencedPeers.map((p) => `@${p.displayName}`).join(' ');

  const compactionState: { compacted: boolean; coveredThroughTurn?: number } = { compacted: false };
  const effectiveUserMessageId = context.prePersistedUserMessageId ?? params.clientMessageId;
  const onMessagesUpdated = createIncrementalMessageUpdater({
    orchestrator: deps.orchestrator,
    context,
    model,
    outboundPriorMessages,
    shareCrossEngineMemory,
    isolatedForeignHistory: !shareCrossEngineMemory && foreignTurnIndices.size > 0,
    compactionState
  });

  const runInput: AgentRunInput = {
    projectId: project.projectId,
    agentId: agent.agentId,
    runId,
    sessionId: agent.agentId,
    workspaceRoot: effectiveWorkspaceRoot,
    mode: runMode,
    ...(context.executionMode !== undefined ? { executionMode: context.executionMode } : {}),
    model,
    userPrompt: effectiveUserPrompt,
    ...(params.attachments && params.attachments.length > 0
      ? { attachments: params.attachments }
      : {}),
    ...(params.fileAttachments && params.fileAttachments.length > 0
      ? { fileAttachments: params.fileAttachments }
      : {}),
    ...(resolvedReferencedPeers.length > 0 ? { referencedPeers: resolvedReferencedPeers } : {}),
    allowPeerCollaboration: allowPeerCollab,
    userMessageSource: context.userMessageSource === 'system' ? 'wakeup' : context.userMessageSource,
    ...(systemPromptOverride !== undefined ? { systemPrompt: systemPromptOverride } : {}),
    ...(customInstructions !== undefined ? { customInstructions } : {}),
    ...(effectiveUserMessageId !== undefined ? { userMessageId: effectiveUserMessageId } : {}),
    initialSeq: deps.orchestrator.getLatestEventSeq(project.projectId),
    fileHashTracker: session.fileHashTracker,
    fileLease: deps.fileLease,
    drainInboxMessages,
    onMessagesUpdated,
    signal: controller.signal,
    ...(groupId !== undefined ? { groupId } : {}),
    ...(collabStaticTopology !== undefined ? { collabStaticTopology } : {}),
    ...(collabGroupSnapshot !== undefined ? { collabGroupSnapshot } : {}),
    knowledgeAllowedTiers: allowedTiers,
    ...(outboundPriorMessages.length > 0 ? { initialMessages: outboundPriorMessages } : {}),
    ...(params.hardConstraints !== undefined ? { hardConstraints: params.hardConstraints } : {}),
    ...(params.activeSubPath !== undefined ? { activeSubPath: params.activeSubPath } : {}),
    ...(params.compactFocus !== undefined ? { compactFocus: params.compactFocus } : {}),
    ...(effectiveReasoningEffort !== undefined
      ? { reasoningEffort: effectiveReasoningEffort }
      : {}),
    ...(effectivePermissionPolicy !== undefined
      ? { permissionPolicy: effectivePermissionPolicy }
      : {}),
    sessionAllowRules: session.sessionAllowRules,
    onSessionAllowRulesChanged: (rules) => {
      for (const rule of rules) {
        session.sessionAllowRules.add(rule);
      }
      persistAgentSessionAllowRules(deps.orchestrator, agent.agentId, session);
    },
    tokenEstimator: deps.getTokenEstimatorForModel(model.id),
    ...(maxPriorTurn > 0 ? { turnIndexBase: maxPriorTurn } : {}),
    onContextCompacted: (coveredThroughTurn) => {
      compactionState.compacted = true;
      if (coveredThroughTurn !== undefined) {
        compactionState.coveredThroughTurn = Math.max(
          compactionState.coveredThroughTurn ?? 0,
          coveredThroughTurn
        );
      }
    },
    ...(shareCrossEngineMemory
      ? { projectionCache: session.projectionCache }
      : {
          disableSharedStateCard: true,
          isolatedProjectionCache:
            (session.isolatedProjectionCache ??= new SessionProjectionCache())
        })
  };

  await deps.orchestrator.updateAgentLifecycleState(agent.agentId, 'WORKING');

  let stateCardPersisted = false;
  const persistStateCardOnce = async (): Promise<void> => {
    if (stateCardPersisted) return;
    stateCardPersisted = true;
    const previousEngineType = session.lastEngineType;
    session.lastEngineType = 'native';
    if (!shareCrossEngineMemory || session.messages.length === 0) return;
    const activePlan = deps.orchestrator.store.getAgentPlan(agent.agentId);
    await updateDeterministicStateCard({
      projectId: project.projectId, agentId: agent.agentId, workspaceRoot: effectiveWorkspaceRoot,
      messages: session.messages, anchors: deps.anchors,
      ...(activePlan !== undefined ? { activePlan } : {}),
      currentEngineType: 'native',
      ...(previousEngineType !== undefined ? { previousEngineType } : {}),
      currentModelId: model.id, now: deps.nowFn()
    }).catch(() => {});
  };

  let recordedEvents = [] as AgentRunSummary['events'];
  let emittedApprovalResolutions = new Set<string>();
  let emittedChoiceResolutions = new Set<string>();
  let finalState: AgentLifecycleState = 'WAITING';
  let endedPaused = false;
  let runFinalStatus: 'completed' | 'aborted' | 'failed' = 'completed';
  let runTokensDelta = 0;
  let runTurnsDelta = 0;

  try {
    const consumed = await consumeNativeRuntimeEvents({
      orchestrator: deps.orchestrator,
      interactions: deps.interactions,
      preRegisteredApprovals: deps.preRegisteredApprovals,
      context,
      model,
      stream: runtime.runTurnLoop(runInput),
      onProviderAuthError: deps.onProviderAuthError,
      beforeRecordRunFinished: async (status) => {
        flushPendingRemoteSyncMessagesIntoSession({
          orchestrator: deps.orchestrator,
          projectId: project.projectId,
          agentId: agent.agentId,
          session,
          runId,
          modelId: model.id
        });
        if (status === 'completed') await persistStateCardOnce();
      }
    });
    recordedEvents = consumed.recordedEvents;
    emittedApprovalResolutions = consumed.emittedApprovalResolutions;
    emittedChoiceResolutions = consumed.emittedChoiceResolutions;
    finalState = consumed.finalState;
    endedPaused = consumed.endedPaused;
    runFinalStatus = consumed.runFinalStatus;
    runTokensDelta = consumed.runTokensDelta;
    runTurnsDelta = consumed.runTurnsDelta;
  } catch (err) {
    runFinalStatus = controller.signal.aborted ? 'aborted' : 'failed';
    const authStatus = detectProviderAuthHttpStatus(err);
    if (authStatus !== undefined && deps.onProviderAuthError) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      await Promise.resolve(
        deps.onProviderAuthError({
          projectId: project.projectId,
          agentId: agent.agentId,
          runId,
          model,
          status: authStatus,
          errorMessage
        })
      ).catch(() => {});
    }
    throw err;
  } finally {
    await deps.interactions.cleanupPendingApprovalsForRun(
      project.projectId,
      agent.agentId,
      runId,
      groupId,
      emittedApprovalResolutions
    );
    await deps.interactions.cleanupPendingChoicesForRun(
      project.projectId,
      agent.agentId,
      runId,
      groupId,
      emittedChoiceResolutions
    );
    if (
      (runFinalStatus === 'failed' || runFinalStatus === 'aborted' || controller.signal.aborted) &&
      session.messages.length === priorLen &&
      context.prePersistedUserMessageId
    ) {
      try {
        if (
          !persistMessagesPreservingPendingRemoteSync({
            orchestrator: deps.orchestrator,
            projectId: project.projectId,
            agentId: agent.agentId,
            session,
            runId,
            modelId: model.id
          })
        ) {
          deps.orchestrator.store.truncateAgentMessagesAfter({
            agentId: agent.agentId,
            keepCount: priorLen
          });
        }
      } catch {
        // Best-effort rollback of failed/aborted pre-persisted user slot
      }
    }
    flushPendingRemoteSyncMessagesIntoSession({
      orchestrator: deps.orchestrator,
      projectId: project.projectId,
      agentId: agent.agentId,
      session,
      runId,
      modelId: model.id
    });
    if (!endedPaused) {
      finalState = 'WAITING';
      await deps.orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING').catch((err) => {
        if (!(err instanceof OrchestratorNotFoundError)) throw err;
      });
    }
    try {
      deps.orchestrator.store.pruneOldDeltaEvents(project.projectId);
    } catch {
      // Best-effort incremental storage hygiene.
    }
    if (session.activeRun) {
      session.activeRun.swarmCompletion = {
        projectId: project.projectId,
        agentId: agent.agentId,
        runId,
        status: endedPaused ? 'paused' : runFinalStatus,
        tokensDelta: runTokensDelta,
        turnsDelta: runTurnsDelta
      };
    }
    if (runFinalStatus === 'completed') {
      await persistStateCardOnce();
    }
  }

  return {
    projectId: project.projectId,
    agentId: agent.agentId,
    runId,
    ...(groupId !== undefined ? { groupId } : {}),
    events: recordedEvents,
    messages: cloneCanonicalMessages(session.messages),
    finalLifecycleState: finalState
  };
}
