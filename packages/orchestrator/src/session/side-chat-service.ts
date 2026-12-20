import {
  normalizeReasoningEffort,
  type AgentInstanceSummary,
  type CanonicalMessage,
  type ContentBlock,
  type ModelProfile,
  type SessionSideChatRpcParams,
  type SessionSideChatRpcResult,
  type TokenUsage
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorValidationError
} from '../orchestrator.js';
import { filterMessagesByEngineOrigin } from './clearance-anchors.js';
import {
  refreshKnownDocClearances,
  sanitizeMessagesForModelClearance
} from './clearance-guard.js';
import type { CompactionServiceDeps } from './compaction-service.js';
import { extractCanonicalMessageText } from './message-helpers.js';
import { reconcileReasoningEffortForModel } from './model-helpers.js';
import { assertAgentInProject, resolveEffectiveWorkspaceRoot } from './session-state.js';

/**
 * Executes a context-isolated companion Side-Chat turn against a native provider.
 * Reads a bounded snapshot of the parent agent's recent turns strictly read-only.
 */
export async function runAgentSideChat(
  deps: CompactionServiceDeps,
  params: SessionSideChatRpcParams
): Promise<SessionSideChatRpcResult> {
  const prompt = params.prompt.trim();
  if (!prompt) {
    throw new OrchestratorValidationError('Side chat prompt must be non-empty.');
  }

  const { project, agent } = assertAgentInProject(
    deps.orchestrator,
    params.projectId,
    params.parentAgentId
  );
  if (!deps.provider) {
    throw new OrchestratorValidationError(
      'Side chat requires a configured native model provider.'
    );
  }

  const requestedModelId = params.modelId?.trim();
  const fallbackModelId = deps.getFallbackModelId();
  let model: ModelProfile;
  if (requestedModelId && requestedModelId.length > 0 && requestedModelId !== agent.modelId) {
    const fromRegistry =
      deps.modelRegistry.get(requestedModelId) ??
      deps.externalModelRegistry?.get(requestedModelId);
    if (fromRegistry) {
      model = fromRegistry;
    } else if (deps.resolveModelFn) {
      model = await deps.resolveModelFn({ ...agent, modelId: requestedModelId });
    } else {
      model = await deps.resolveModel(agent, fallbackModelId);
    }
  } else {
    model = await deps.resolveModel(agent, fallbackModelId);
  }

  const provider =
    typeof deps.provider === 'function' ? await deps.provider(agent, model) : deps.provider;

  const existingSession = deps.getOrCreateSession(agent.agentId);
  await refreshKnownDocClearances(deps.knowledge, project.projectId, existingSession);
  const shareCrossEngineMemory = deps.getGeneralPreferences?.().shareCrossEngineMemory !== false;
  const fullParentMessages = existingSession.messages;
  const sideAllowedTiers = deps.resolveAllowedTiers(project.projectId, agent.agentId, model);
  const now = deps.nowFn();
  const maxParentTurn = fullParentMessages.reduce((max, m) => Math.max(max, m.turnIndex), 0);
  const rawHistoryMessages: CanonicalMessage[] = [];
  for (const item of params.history ?? []) {
    const text = item.text.trim();
    if (text.length === 0) continue;
    rawHistoryMessages.push({
      id: `side_${rawHistoryMessages.length + 1}`,
      role: item.role,
      turnIndex: maxParentTurn + rawHistoryMessages.length + 1,
      blocks: [{ type: 'text', text }],
      createdAt: now
    });
  }
  const combinedSanitized = sanitizeMessagesForModelClearance({
    messages: [...fullParentMessages, ...rawHistoryMessages],
    allowedTiers: sideAllowedTiers,
    activeModelId: model.id,
    docClearances: existingSession.observedDocClearance,
    lineageClearances: existingSession.observedLineageClearance
  }).messages;
  const sanitizedFullParent = combinedSanitized.slice(0, fullParentMessages.length);
  const sanitizedParent = shareCrossEngineMemory
    ? sanitizedFullParent
    : filterMessagesByEngineOrigin(sanitizedFullParent, 'native');
  const sanitizedHistory = combinedSanitized.slice(fullParentMessages.length);
  const recentParentTurns = sanitizedParent.slice(-8);

  const snapshotLines: string[] = [];
  for (const msg of recentParentTurns) {
    const text = extractCanonicalMessageText(msg).trim();
    const toolNames = msg.blocks
      .filter((b): b is Extract<ContentBlock, { type: 'tool_call' }> => b.type === 'tool_call')
      .map((b) => b.toolName);
    if (text.length === 0 && toolNames.length === 0) {
      continue;
    }
    const roleLabel = msg.role === 'user' ? 'User' : 'Assistant';
    const clipped = text.length > 1_200 ? `${text.slice(0, 1_197)}...` : text;
    const toolSuffix = toolNames.length > 0 ? ` [tools: ${toolNames.join(', ')}]` : '';
    snapshotLines.push(`${roleLabel}: ${clipped}${toolSuffix}`);
  }

  const effectiveWorkspaceRoot = resolveEffectiveWorkspaceRoot(project, agent);
  const isProjectAgent = project.projectId !== GENERAL_WORKSPACE_PROJECT_ID;
  const customInstructions = deps.getGeneralPreferences?.().customInstructions?.trim();

  const systemSections: string[] = [
    [
      'You are Fugue Side Chat, a context-isolated companion assistant running beside the main thread.',
      'You have a read-only snapshot of the main conversation for reference. Your replies do NOT modify the main thread or execute tools.',
      'Keep answers concise, concrete, and easy to copy or summarize back into the main conversation.',
      `Active Runtime Model: ${model.displayName} (${model.id})`
    ].join('\n')
  ];

  if (customInstructions && customInstructions.length > 0) {
    systemSections.push(`## User Instructions\n${customInstructions}`);
  }
  if (isProjectAgent) {
    systemSections.push(
      `## Parent Workspace Context (Read-Only)\nProject: ${project.name}\nWorkspace Root: ${effectiveWorkspaceRoot}\nParent Agent: ${agent.displayName}`
    );
  }
  if (snapshotLines.length > 0) {
    systemSections.push(
      `## Main Thread Snapshot (Last ${snapshotLines.length} Turns, Read-Only)\n${snapshotLines.join('\n\n')}`
    );
  }

  const canonicalMessages: CanonicalMessage[] = sanitizedHistory.map((msg, idx) => ({
    ...msg,
    turnIndex: idx + 1
  }));
  const turnIndex = canonicalMessages.length + 1;
  canonicalMessages.push({
    id: `side_${turnIndex}`,
    role: 'user',
    turnIndex,
    blocks: [{ type: 'text', text: prompt }],
    createdAt: now
  });

  const reasoningEffort = reconcileReasoningEffortForModel(
    normalizeReasoningEffort(params.reasoningEffort) ??
      deps.resolveEffectiveReasoningEffort(agent),
    model
  );

  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  let usage: TokenUsage | undefined;

  for await (const chunk of provider.streamInference({
    model,
    systemPrompt: systemSections.join('\n\n'),
    messages: canonicalMessages,
    tools: [],
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {})
  })) {
    if (chunk.type === 'text_delta') textParts.push(chunk.delta);
    else if (chunk.type === 'thinking_delta') thinkingParts.push(chunk.delta);
    else if (chunk.type === 'usage') usage = chunk.usage;
  }

  const thinking = thinkingParts.join('');
  return {
    text: textParts.join(''),
    ...(thinking.length > 0 ? { thinking } : {}),
    modelId: model.id,
    ...(usage !== undefined ? { usage } : {})
  };
}

/**
 * Generates a concise one-shot text completion without mutating any agent session history.
 */
export async function generateShortTextCompletion(
  deps: Pick<
    CompactionServiceDeps,
    'orchestrator' | 'provider' | 'getFallbackModelId' | 'resolveModel' | 'nowFn'
  >,
  prompt: string,
  options: { projectId: string; agentId?: string; modelId?: string }
): Promise<{ message: string; modelId: string } | null> {
  if (!deps.provider) {
    return null;
  }
  let refAgent: AgentInstanceSummary | undefined;
  if (options.agentId) {
    refAgent = deps.orchestrator.store.getAgent(options.agentId);
  }
  if (!refAgent) {
    refAgent = deps.orchestrator.store.listProjectAgents(options.projectId)[0];
  }
  const fallbackModelId = deps.getFallbackModelId();
  const syntheticAgent: AgentInstanceSummary = refAgent ?? {
    agentId: 'git-commit-helper',
    projectId: options.projectId,
    displayName: 'Git Helper',
    engineType: 'native',
    modelId: options.modelId?.trim() || fallbackModelId || 'gpt-4.1',
    isolationMode: 'shared_tree',
    lifecycleState: 'WAITING',
    createdAt: deps.nowFn()
  };
  const effectiveAgent =
    options.modelId && options.modelId.trim().length > 0
      ? { ...syntheticAgent, modelId: options.modelId.trim() }
      : syntheticAgent;

  const model = await deps.resolveModel(effectiveAgent, fallbackModelId);
  const provider =
    typeof deps.provider === 'function'
      ? await deps.provider(effectiveAgent, model)
      : deps.provider;

  const textParts: string[] = [];
  for await (const chunk of provider.streamInference({
    model,
    systemPrompt:
      'You write crisp, accurate single-line Conventional Commits messages. Output only the commit message line.',
    messages: [
      {
        id: 'commit_gen_1',
        role: 'user',
        turnIndex: 1,
        blocks: [{ type: 'text', text: prompt }],
        createdAt: deps.nowFn()
      }
    ],
    tools: [],
    maxOutputTokens: 120
  })) {
    if (chunk.type === 'text_delta') {
      textParts.push(chunk.delta);
    }
  }
  const message = textParts.join('').trim();
  return message.length > 0 ? { message, modelId: model.id } : null;
}
