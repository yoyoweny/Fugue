import { randomUUID } from 'node:crypto';
import {
  NativeRuntimeKernel,
  type DynamicTokenEstimator,
  type RuntimeKernelOptions
} from '@fugue/core';
import type { TemporalKnowledgeEngine } from '@fugue/knowledge';
import type {
  AccessClearanceTier,
  AgentInstanceSummary,
  GeneralUserPreferences,
  ModelProfile,
  ModelProviderAdapter,
  ReasoningEffortLevel,
  SessionCompactRpcParams,
  SessionCompactRpcResult,
  Tier0AnchorStore,
  TraceRecorder
} from '@fugue/protocol';
import {
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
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
  if (!deps.provider) {
    throw new OrchestratorValidationError(
      'Session compaction requires a configured native model provider.'
    );
  }

  const model = await deps.resolveModel(agent, deps.getFallbackModelId());
  const provider =
    typeof deps.provider === 'function' ? await deps.provider(agent, model) : deps.provider;
  const allowedTiers = deps.resolveAllowedTiers(project.projectId, agent.agentId, model);
  const effectiveWorkspaceRoot = resolveEffectiveWorkspaceRoot(project, agent);

  const kernel = new NativeRuntimeKernel(
    {
      provider,
      tools: [],
      trace: deps.trace,
      anchors: deps.anchors,
      ...(deps.knowledge !== undefined ? { knowledge: deps.knowledge } : {})
    },
    deps.kernelOptions
  );

  const splitCollab =
    typeof deps.orchestrator.buildSplitCollabContextForAgent === 'function'
      ? await deps.orchestrator.buildSplitCollabContextForAgent(agent.agentId)
      : undefined;

  const compactRunId = `compact_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const customInstructions = deps.getGeneralPreferences?.().customInstructions?.trim();
  const result = await kernel.compactSessionNow({
    projectId: project.projectId,
    agentId: agent.agentId,
    runId: compactRunId,
    sessionId: agent.agentId,
    workspaceRoot: effectiveWorkspaceRoot,
    model,
    messages: cloneCanonicalMessages(session.messages),
    ...(params.focus?.trim() ? { focusInstruction: params.focus.trim() } : {}),
    ...(customInstructions ? { customInstructions } : {}),
    ...(splitCollab?.groupId !== undefined ? { groupId: splitCollab.groupId } : {}),
    ...(splitCollab?.staticTopology !== undefined
      ? { collabStaticTopology: splitCollab.staticTopology }
      : {}),
    ...(splitCollab?.dynamicSnapshot !== undefined
      ? { collabGroupSnapshot: splitCollab.dynamicSnapshot }
      : {}),
    ...(deps.knowledge !== undefined ? { knowledgeAllowedTiers: allowedTiers } : {}),
    tokenEstimator: deps.getTokenEstimatorForModel(model.id),
    projectionCache: session.projectionCache,
    seq: deps.orchestrator.getLatestEventSeq(project.projectId)
  });

  if (result.compacted) {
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
