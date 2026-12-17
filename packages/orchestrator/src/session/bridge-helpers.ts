import {
  buildCrossEngineHandoffPrompt,
  classifyBridgeFailureReason,
  type BridgeDispatchParams
} from '@fugue/bridges';
import {
  normalizeExecutionPermissionMode,
  type AnchoredStateCard,
  type CanonicalMessage,
  type ContentBlock,
  type CrossEngineContextHandoff,
  type EventEnvelope,
  type ExecutionPermissionPolicy
} from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { SessionBridgeRegistry } from './bridge-registry.js';
import { cloneCanonicalMessages } from './message-helpers.js';
import { resolveBridgeDispatchModel } from './model-helpers.js';
import type {
  BridgeFailure,
  BridgedAgentEngineType,
  ExtendedBridgeDispatchParams,
  RunContext,
  SessionBridge
} from './types.js';

export const BRIDGE_PLAN_MODE_PREFIX = [
  '[Execution Mode: PLAN (Read-Only)]',
  'You are strictly in read-only Plan mode. Do NOT edit, create, or delete files, and do NOT execute mutating shell commands.',
  'Inspect relevant context read-only, present a clear step-by-step plan, and wait for the user to confirm switching to Build mode before applying changes.'
].join('\n');

export function classifyBridgeFailure(detail: string): BridgeFailure {
  for (const reason of ['quota_exhausted', 'rate_limited', 'unavailable'] as const) {
    if (detail.startsWith(`[BRIDGE_FALLBACK:${reason}]`)) return { reason, detail };
  }
  return { reason: classifyBridgeFailureReason(detail), detail };
}

export async function* streamBridgePrompt(
  bridge: SessionBridge,
  params: BridgeDispatchParams
): AsyncIterable<EventEnvelope | { error: unknown }> {
  try {
    yield* bridge.dispatchPrompt(params);
  } catch (error) {
    yield { error };
  }
}

export async function buildBridgeDispatchRequest(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  bridges: SessionBridgeRegistry;
  bridge: SessionBridge;
  engineType: BridgedAgentEngineType;
  context: RunContext;
  scope: { projectId: string; agentId: string; runId: string; groupId?: string };
  effectiveReasoningEffort?: ExtendedBridgeDispatchParams['reasoningEffort'];
  getPermissionPolicy?: () => ExecutionPermissionPolicy;
  loadStateCard: (
    projectId: string,
    agentId: string
  ) => Promise<AnchoredStateCard | undefined>;
  approvalHandler: BridgeDispatchParams['approvalHandler'];
}): Promise<ExtendedBridgeDispatchParams> {
  const {
    orchestrator,
    bridges,
    bridge,
    engineType,
    context,
    scope,
    effectiveReasoningEffort,
    getPermissionPolicy,
    loadStateCard,
    approvalHandler
  } = params;
  const { project, agent, session, controller, effectiveWorkspaceRoot } = context;

  const configuredBridgeModel =
    bridge.getConfiguredModel?.() ?? bridges.getMetadata(engineType)?.model;
  const dispatchModel = resolveBridgeDispatchModel(
    engineType,
    agent.modelId,
    configuredBridgeModel
  );
  const resolvedBridgePermMode =
    normalizeExecutionPermissionMode(context.params.permissionMode) ??
    normalizeExecutionPermissionMode(agent.permissionMode) ??
    getPermissionPolicy?.().mode;

  let contextHandoff: CrossEngineContextHandoff | undefined;
  if (
    context.priorCanonicalMessages.length > 0 &&
    (session.lastEngineType !== engineType ||
      bridge.capabilities?.supportsSessionHistory !== true)
  ) {
    const stateCard = await loadStateCard(project.projectId, agent.agentId).catch(() => undefined);
    const built = buildCrossEngineHandoffPrompt(context.priorCanonicalMessages, engineType, {
      ...(session.lastEngineType !== undefined ? { fromEngine: session.lastEngineType } : {}),
      ...(stateCard !== undefined ? { stateCard } : {})
    });
    if (built.summaryMarkdown.length > 0) {
      contextHandoff = built;
    }
  }

  const dispatchPromptText =
    context.executionMode === 'plan'
      ? `${BRIDGE_PLAN_MODE_PREFIX}\n\n${context.params.prompt}`
      : context.params.prompt;

  return {
    ...scope,
    initialSeq: orchestrator.getLatestEventSeq(project.projectId),
    workspaceRoot: effectiveWorkspaceRoot,
    prompt: dispatchPromptText,
    signal: controller.signal,
    ...(dispatchModel !== undefined ? { model: dispatchModel } : {}),
    ...(effectiveReasoningEffort !== undefined
      ? { reasoningEffort: effectiveReasoningEffort }
      : {}),
    ...(resolvedBridgePermMode !== undefined ? { permissionMode: resolvedBridgePermMode } : {}),
    ...(context.executionMode !== undefined ? { executionMode: context.executionMode } : {}),
    approvalHandler,
    ...(contextHandoff !== undefined ? { contextHandoff } : {})
  };
}

export function finalizeBridgeSessionTranscript(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  context: RunContext;
  engineType: BridgedAgentEngineType;
  baseTurn: number;
  userMessage: CanonicalMessage;
  assistantThinking: string;
  assistantText: string;
  finished: boolean;
  endedPaused: boolean;
  nativeCompleted: boolean;
  bridgeFinalStatus: 'completed' | 'aborted' | 'failed';
  bridgeTokensDelta: number;
  nowFn: () => number;
}): void {
  const {
    orchestrator,
    context,
    engineType,
    baseTurn,
    userMessage,
    assistantThinking,
    assistantText,
    finished,
    endedPaused,
    nativeCompleted,
    bridgeFinalStatus,
    bridgeTokensDelta,
    nowFn
  } = params;
  const { project, agent, session, runId, controller } = context;

  const blocks: ContentBlock[] = [];
  if (assistantThinking.length > 0) {
    blocks.push({ type: 'thinking', thinking: assistantThinking });
  }
  if (assistantText.length > 0) {
    blocks.push({ type: 'text', text: assistantText });
  }
  if (blocks.length > 0) {
    session.messages.push({
      id: `${runId}_msg_assistant_${baseTurn}`,
      role: 'assistant',
      turnIndex: baseTurn,
      blocks,
      createdAt: nowFn()
    });
  } else if (session.messages.at(-1) === userMessage) {
    session.messages.pop();
  }
  try {
    orchestrator.store.replaceAgentMessages({
      projectId: project.projectId,
      agentId: agent.agentId,
      messages: cloneCanonicalMessages(session.messages),
      runId,
      modelId: agent.modelId
    });
  } catch {
    // Best-effort persistence
  }
  if (finished && bridgeFinalStatus === 'completed') {
    session.lastEngineType = engineType;
  }
  if (session.activeRun && !nativeCompleted) {
    session.activeRun.swarmCompletion = {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId,
      status: endedPaused
        ? 'paused'
        : finished
          ? bridgeFinalStatus
          : controller.signal.aborted
            ? 'aborted'
            : 'failed',
      tokensDelta: bridgeTokensDelta,
      turnsDelta: finished && bridgeFinalStatus === 'completed' ? 1 : 0
    };
  }
}
