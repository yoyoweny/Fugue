import { randomUUID } from 'node:crypto';
import { formatStateCardMarkdown } from '@fugue/client-core';
import {
  cloneAnchoredStateCard,
  NativeRuntimeKernel,
  SessionProjectionCache,
  type DynamicTokenEstimator,
  type RuntimeKernelOptions
} from '@fugue/core';
import type { TemporalKnowledgeEngine } from '@fugue/knowledge';
import type {
  AccessClearanceTier,
  AgentInstanceSummary,
  AnchoredStateCard,
  GeneralUserPreferences,
  ModelProfile,
  ModelProviderAdapter,
  ReasoningEffortLevel,
  SessionCompactRpcParams,
  SessionCompactRpcResult,
  Tier0AnchorStore,
  TraceRecorder
} from '@fugue/protocol';
import { sanitizeAgentPlanForMcp } from '../mcp-memory/session-extractors.js';
import {
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import {
  createClearanceFilteredAnchorStore,
  createNoOpAnchorStore,
  filterMessagesByEngineOrigin,
  sessionHasExceedingClearanceTaint
} from './clearance-anchors.js';
import {
  refreshKnownDocClearances,
  sanitizeMessagesForModelClearance
} from './clearance-guard.js';
import {
  updateDeterministicStateCardUnlocked,
  withStateCardLock
} from './deterministic-state-card.js';
import { cloneCanonicalMessages } from './message-helpers.js';
import { assertAgentInProject, resolveEffectiveWorkspaceRoot } from './session-state.js';
import type {
  AgentSessionState,
  ModelProfileLookup,
  ModelProfileResolver,
  ProviderResolver
} from './types.js';

export { generateShortTextCompletion, runAgentSideChat } from './side-chat-service.js';

export interface CompactionServiceDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly anchors: Tier0AnchorStore;
  readonly trace: TraceRecorder;
  readonly knowledge?: TemporalKnowledgeEngine;
  readonly provider?: ModelProviderAdapter | ProviderResolver;
  readonly kernelOptions?: Omit<RuntimeKernelOptions, 'approvalHandler'>;
  readonly modelRegistry: ReadonlyMap<string, ModelProfile>;
  readonly externalModelRegistry?: ModelProfileLookup;
  readonly resolveModelFn?: ModelProfileResolver;
  readonly getFallbackModelId: () => string | undefined;
  readonly getGeneralPreferences?: () => GeneralUserPreferences;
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
  readonly evictBridgeSessions?: (agentId: string) => Promise<void>;
}

/**
 * Explicitly compacts an idle agent session into a refreshed Tier-2 `AnchoredStateCard`
 * while keeping canonical `session_messages` intact (`session.compact`, `v0.6.0`).
 */
export async function compactAgentSession(
  deps: CompactionServiceDeps,
  params: SessionCompactRpcParams
): Promise<SessionCompactRpcResult> {
  const { project, agent } = assertAgentInProject(
    deps.orchestrator,
    params.projectId,
    params.agentId
  );
  const session = deps.getOrCreateSession(agent.agentId);
  if (session.activeRun) {
    throw new OrchestratorValidationError(
      `Cannot compact session while agent "${agent.agentId}" has an active run.`
    );
  }
  const effectiveWorkspaceRoot = resolveEffectiveWorkspaceRoot(project, agent);
  const compactRunId = `compact_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const shareCrossEngineMemory = deps.getGeneralPreferences?.().shareCrossEngineMemory !== false;
  await refreshKnownDocClearances(deps.knowledge, project.projectId, session);

  let resolvedModel: ModelProfile | undefined;
  let resolvedProvider: ModelProviderAdapter | undefined;
  if (deps.provider && (shareCrossEngineMemory || agent.engineType === 'native')) {
    try {
      const model = await deps.resolveModel(agent, deps.getFallbackModelId());
      const provider =
        typeof deps.provider === 'function' ? await deps.provider(agent, model) : deps.provider;
      resolvedModel = model;
      resolvedProvider = provider;
    } catch {
      // Zero-API-key or ACP-only configuration: gracefully fall back to deterministic Tier-0/1 compaction.
      resolvedModel = undefined;
      resolvedProvider = undefined;
    }
  }

  if (!resolvedModel || !resolvedProvider) {
    const estimator = deps.getTokenEstimatorForModel(agent.modelId || 'deterministic');
    const fallbackModelProfile: ModelProfile = resolvedModel ?? {
      id: agent.modelId || 'deterministic',
      displayName: agent.modelId || 'Deterministic',
      provider: 'openai-compat',
      dialect: 'openai-standard',
      maxContextWindow: 128_000,
      effectiveContextLimit: 64_000,
      maxOutputTokens: 4_096,
      capabilities: { tools: false, thinking: false, vision: false, promptCaching: false },
      trustDomain: 'public_cloud'
    };
    const fallbackTiers: AccessClearanceTier[] = deps.resolveAllowedTiers(
      project.projectId,
      agent.agentId,
      fallbackModelProfile
    );
    const sanitizedCanonical = sanitizeMessagesForModelClearance({
      messages: cloneCanonicalMessages(session.messages),
      allowedTiers: fallbackTiers,
      activeModelId: agent.modelId || 'deterministic',
      docClearances: session.observedDocClearance,
      lineageClearances: session.observedLineageClearance
    }).messages;
    const canonicalMessages = shareCrossEngineMemory
      ? sanitizedCanonical
      : filterMessagesByEngineOrigin(sanitizedCanonical, agent.engineType);
    const effectiveAnchors = shareCrossEngineMemory
      ? createClearanceFilteredAnchorStore({
          base: deps.anchors,
          workspaceRoot: effectiveWorkspaceRoot,
          allowedTiers: fallbackTiers,
          getMessages: () => session.messages,
          docClearances: session.observedDocClearance,
          lineageClearances: session.observedLineageClearance
        })
      : createNoOpAnchorStore(deps.anchors);
    const hasTaint = sessionHasExceedingClearanceTaint({
      messages: session.messages,
      allowedTiers: fallbackTiers,
      docClearances: session.observedDocClearance,
      lineageClearances: session.observedLineageClearance
    });
    const safeActivePlan =
      shareCrossEngineMemory && !hasTaint
        ? (sanitizeAgentPlanForMcp(
            deps.orchestrator.store.getAgentPlan(agent.agentId),
            effectiveWorkspaceRoot,
            fallbackTiers,
            session.observedDocClearance,
            session.observedLineageClearance
          ) ?? undefined)
        : undefined;

    const atomicOutcome = await withStateCardLock(project.projectId, agent.agentId, async () => {
      const previousCard = await effectiveAnchors
        .loadStateCard?.(project.projectId, agent.agentId)
        .catch(() => undefined);
      const priorCardSnapshot: AnchoredStateCard | undefined =
        previousCard !== undefined ? cloneAnchoredStateCard(previousCard) : undefined;
      const beforeSystem =
        previousCard !== undefined ? formatStateCardMarkdown(previousCard) : '';
      const beforeTokens = estimator.estimateMessages(canonicalMessages, beforeSystem, []);

      if (canonicalMessages.length === 0) {
        return {
          empty: true as const,
          beforeTokens,
          priorCardSnapshot
        };
      }

      const updated = await updateDeterministicStateCardUnlocked({
        projectId: project.projectId,
        agentId: agent.agentId,
        workspaceRoot: effectiveWorkspaceRoot,
        messages: canonicalMessages,
        anchors: effectiveAnchors,
        ...(safeActivePlan !== undefined ? { activePlan: safeActivePlan } : {}),
        currentEngineType: agent.engineType,
        ...(agent.modelId ? { currentModelId: agent.modelId } : {}),
        ...(params.focus?.trim() ? { focusInstruction: params.focus.trim() } : {}),
        incrementGeneration: true,
        now: deps.nowFn()
      });

      session.projectionCache.clearSession(agent.agentId);
      session.isolatedProjectionCache?.clearSession(agent.agentId);
      return {
        empty: false as const,
        beforeTokens,
        priorCardSnapshot,
        updated
      };
    });

    const { beforeTokens, priorCardSnapshot } = atomicOutcome;
    if (atomicOutcome.empty) {
      return {
        ok: true,
        compacted: false,
        beforeTokens,
        afterTokens: beforeTokens,
        detail: 'No messages to compact.'
      };
    }

    const compactedCard = atomicOutcome.updated.stateCard;
    if (!compactedCard) {
      return {
        ok: true,
        compacted: false,
        beforeTokens,
        afterTokens: beforeTokens,
        detail: 'No state card changes to compact.'
      };
    }

    const retainedTail = canonicalMessages.slice(-Math.min(2, canonicalMessages.length));
    const afterSystem = formatStateCardMarkdown(compactedCard);
    const afterTokens = estimator.estimateMessages(retainedTail, afterSystem, []);

    deps.orchestrator.store.invalidateEngineHandlesAfterTurn(agent.agentId, 0, deps.nowFn());
    await deps.evictBridgeSessions?.(agent.agentId).catch(() => {});

    const recorded = deps.orchestrator.recordEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: compactRunId,
      timestamp: deps.nowFn(),
      payload: {
        type: 'context.compacted',
        beforeTokens,
        afterTokens,
        stateCard: cloneAnchoredStateCard(compactedCard),
        ...(priorCardSnapshot !== undefined ? { previousStateCard: priorCardSnapshot } : {})
      }
    });
    await deps.trace.appendEvent(recorded).catch(() => {});

    return {
      ok: true,
      compacted: true,
      beforeTokens,
      afterTokens,
      detail: 'Compacted deterministically (Tier-0/1, zero LLM tokens).'
    };
  }

  const model = resolvedModel;
  const provider = resolvedProvider;
  const allowedTiers = deps.resolveAllowedTiers(project.projectId, agent.agentId, model);
  const fullSanitized = sanitizeMessagesForModelClearance({
    messages: cloneCanonicalMessages(session.messages),
    allowedTiers,
    activeModelId: model.id,
    docClearances: session.observedDocClearance,
    lineageClearances: session.observedLineageClearance
  }).messages;
  const sanitizedMessages = shareCrossEngineMemory
    ? fullSanitized
    : filterMessagesByEngineOrigin(fullSanitized, 'native');
  const filteredAnchors = createClearanceFilteredAnchorStore({
    base: deps.anchors,
    workspaceRoot: effectiveWorkspaceRoot,
    allowedTiers,
    getMessages: () => session.messages,
    docClearances: session.observedDocClearance,
    lineageClearances: session.observedLineageClearance,
    disableRead: !shareCrossEngineMemory,
    disableWrite: !shareCrossEngineMemory
  });

  const kernel = new NativeRuntimeKernel(
    {
      provider,
      tools: [],
      trace: deps.trace,
      anchors: filteredAnchors,
      ...(deps.knowledge !== undefined ? { knowledge: deps.knowledge } : {})
    },
    deps.kernelOptions
  );

  const splitCollab =
    typeof deps.orchestrator.buildSplitCollabContextForAgent === 'function'
      ? await deps.orchestrator.buildSplitCollabContextForAgent(agent.agentId)
      : undefined;

  const customInstructions = deps.getGeneralPreferences?.().customInstructions?.trim();
  const result = await withStateCardLock(project.projectId, agent.agentId, () =>
    kernel.compactSessionNow({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: compactRunId,
      sessionId: agent.agentId,
      workspaceRoot: effectiveWorkspaceRoot,
      model,
      messages: sanitizedMessages,
      ...(params.focus?.trim() ? { focusInstruction: params.focus.trim() } : {}),
      ...(customInstructions ? { customInstructions } : {}),
      ...(splitCollab?.groupId !== undefined ? { groupId: splitCollab.groupId } : {}),
      ...(splitCollab?.staticTopology !== undefined
        ? { collabStaticTopology: splitCollab.staticTopology }
        : {}),
      ...(splitCollab?.dynamicSnapshot !== undefined
        ? { collabGroupSnapshot: splitCollab.dynamicSnapshot }
        : {}),
      knowledgeAllowedTiers: allowedTiers,
      tokenEstimator: deps.getTokenEstimatorForModel(model.id),
      ...(shareCrossEngineMemory
        ? { projectionCache: session.projectionCache }
        : {
            disableSharedStateCard: true,
            isolatedProjectionCache:
              (session.isolatedProjectionCache ??= new SessionProjectionCache())
          }),
      seq: deps.orchestrator.getLatestEventSeq(project.projectId)
    })
  );
  if (!shareCrossEngineMemory) {
    session.projectionCache.clearSession(agent.agentId);
  }

  if (result.compacted) {
    deps.orchestrator.store.invalidateEngineHandlesAfterTurn(agent.agentId, 0, deps.nowFn());
    await deps.evictBridgeSessions?.(agent.agentId).catch(() => {});
    const recorded = deps.orchestrator.recordEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: compactRunId,
      timestamp: deps.nowFn(),
      payload: result.event.payload
    });
    await deps.trace.appendEvent(recorded).catch(() => {});
  }

  return {
    ok: true,
    compacted: result.compacted,
    beforeTokens: result.beforeTokens,
    afterTokens: result.afterTokens
  };
}
