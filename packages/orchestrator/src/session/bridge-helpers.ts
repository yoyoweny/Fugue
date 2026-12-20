import { buildFullProjectionHandoff } from '@fugue/client-core';
import { classifyBridgeFailureReason, type BridgeDispatchParams } from '@fugue/bridges';
import {
  normalizeExecutionPermissionMode,
  type AnchoredStateCard,
  type CrossEngineContextHandoff,
  type EventEnvelope,
  type ExecutionPermissionPolicy,
  type GeneralUserPreferences
} from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { SessionBridgeRegistry } from './bridge-registry.js';
import { resolveBridgeDispatchModel } from './model-helpers.js';
import type {
  BridgeFailure,
  BridgedAgentEngineType,
  ExtendedBridgeDispatchParams,
  RunContext,
  SessionBridge
} from './types.js';

export {
  BRIDGE_TOOL_ARCHIVE_BYTE_THRESHOLD,
  buildBridgeToolResultBlock
} from './bridge-tool-result.js';

export {
  createBridgeTranscriptAccumulator,
  finalizeBridgeSessionTranscript,
  hasSubstantiveBridgeAssistantOutput,
  recordBridgeTranscriptEvent,
  type BridgeTerminalStatus,
  type BridgeTranscriptAccumulator,
  type BridgeTranscriptRound,
  type RecordedBridgeFileDiff,
  type RecordedBridgeToolCall,
  type RecordedBridgeToolResult
} from './bridge-transcript.js';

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
  getGeneralPreferences?: () => GeneralUserPreferences;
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
    getGeneralPreferences,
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

  const shareCrossEngineMemory = getGeneralPreferences?.().shareCrossEngineMemory ?? true;
  let contextHandoff: CrossEngineContextHandoff | undefined;
  if (
    shareCrossEngineMemory &&
    context.priorCanonicalMessages.length > 0 &&
    (session.lastEngineType !== engineType ||
      bridge.capabilities?.supportsSessionHistory !== true)
  ) {
    const stateCard = await loadStateCard(project.projectId, agent.agentId).catch(() => undefined);
    const built = buildFullProjectionHandoff({
      messages: context.priorCanonicalMessages,
      targetEngine: engineType,
      ...(session.lastEngineType !== undefined ? { fromEngine: session.lastEngineType } : {}),
      ...(stateCard !== undefined ? { stateCard } : {}),
      workspaceRoot: effectiveWorkspaceRoot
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
