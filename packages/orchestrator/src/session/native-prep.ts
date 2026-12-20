import {
  DEFAULT_SYSTEM_PROMPT,
  GENERAL_CHAT_SYSTEM_PROMPT,
  NativeRuntimeKernel,
  type AgentRuntime,
  type RuntimeKernelOptions
} from '@fugue/core';
import {
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  normalizeExecutionPermissionMode,
  type ExecutionPermissionPolicy,
  type GeneralUserPreferences
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorValidationError
} from '../orchestrator.js';
import type { SkillsManager } from '../skills-manager.js';
import type { SwarmEngine } from '../swarm-engine.js';
import { createClearanceFilteredAnchorStore } from './clearance-anchors.js';
import { refreshKnownDocClearances } from './clearance-guard.js';
import { createSessionApprovalHandler } from './interaction-bridge.js';
import type { NativeRunnerDeps } from './native-runner.js';
import type { AgentRuntimeFactoryContext, NativeRun, RunContext } from './types.js';

export async function resolveNativeRuntime(
  deps: Pick<
    NativeRunnerDeps,
    'runtimeFactory' | 'staticRuntime' | 'provider' | 'verificationHooks' | 'kernelOptions'
  >,
  ctx: AgentRuntimeFactoryContext
): Promise<AgentRuntime> {
  if (deps.runtimeFactory) {
    return deps.runtimeFactory(ctx);
  }
  if (deps.staticRuntime) {
    return deps.staticRuntime;
  }
  if (!deps.provider) {
    throw new OrchestratorValidationError(
      'AgentSessionHost requires either `runtimeFactory`, `runtime`, or `provider` to execute agents.'
    );
  }

  const provider =
    typeof deps.provider === 'function' ? await deps.provider(ctx.agent, ctx.model) : deps.provider;

  return new NativeRuntimeKernel(
    {
      provider,
      tools: ctx.tools,
      trace: ctx.trace,
      anchors: ctx.anchors,
      ...(ctx.knowledge !== undefined ? { knowledge: ctx.knowledge } : {}),
      ...(deps.verificationHooks !== undefined
        ? { verificationHooks: deps.verificationHooks }
        : {})
    },
    {
      ...(deps.kernelOptions ?? {}),
      approvalHandler: ctx.approvalHandler,
      ...(ctx.userChoiceHandler !== undefined ? { userChoiceHandler: ctx.userChoiceHandler } : {})
    }
  );
}

export async function prepareNativeRun(
  deps: NativeRunnerDeps,
  context: RunContext,
  fallbackModelId?: string
): Promise<NativeRun> {
  const { project, agent, session, controller, swarmMode, params, effectiveWorkspaceRoot } = context;
  const model = await deps.resolveModel(agent, fallbackModelId);
  const allowedTiers = deps.resolveAllowedTiers(project.projectId, agent.agentId, model);
  await refreshKnownDocClearances(deps.knowledge, project.projectId, session);
  const shareCrossEngineMemory = deps.getGeneralPreferences?.().shareCrossEngineMemory !== false;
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

  const tools = await deps.buildToolsForAgent(project, agent, model, allowedTiers, {
    swarmMode,
    initialGoal: params.prompt.replace(/^\/swarm\s*/i, '').trim()
  });

  const approvalHandler = createSessionApprovalHandler(
    {
      orchestrator: deps.orchestrator,
      interactions: deps.interactions,
      pendingDirectoryScopes: deps.pendingDirectoryScopes,
      preRegisteredApprovals: deps.preRegisteredApprovals,
      getOrCreateSession: deps.getOrCreateSession
    },
    controller.signal,
    effectiveWorkspaceRoot
  );
  const userChoiceHandler = deps.interactions.createUserChoiceHandler(controller.signal);

  const runtime = await resolveNativeRuntime(deps, {
    project,
    agent,
    model,
    allowedTiers,
    tools,
    approvalHandler,
    userChoiceHandler,
    fileLease: deps.fileLease,
    ...(deps.knowledge !== undefined ? { knowledge: deps.knowledge } : {}),
    anchors: filteredAnchors,
    trace: deps.trace
  });

  return { runtime, model, allowedTiers };
}

export function resolveEffectivePermissionPolicy(params: {
  getPermissionPolicy?: () => ExecutionPermissionPolicy;
  paramMode?: ExecutionPermissionPolicy['mode'];
  agentMode?: ExecutionPermissionPolicy['mode'];
}): ExecutionPermissionPolicy | undefined {
  const hasPermissionPolicy =
    params.getPermissionPolicy !== undefined ||
    params.paramMode !== undefined ||
    params.agentMode !== undefined;
  if (!hasPermissionPolicy) {
    return undefined;
  }
  const basePolicy = params.getPermissionPolicy?.() ?? DEFAULT_EXECUTION_PERMISSION_POLICY;
  const resolvedMode =
    normalizeExecutionPermissionMode(params.paramMode) ??
    normalizeExecutionPermissionMode(params.agentMode) ??
    basePolicy.mode;
  return {
    ...basePolicy,
    mode: resolvedMode,
    allowedCommandPrefixes: [...basePolicy.allowedCommandPrefixes],
    deniedCommandPatterns: [...basePolicy.deniedCommandPatterns]
  };
}

export async function buildNativeSystemPromptConfig(params: {
  context: RunContext;
  kernelOptions?: Omit<RuntimeKernelOptions, 'approvalHandler'>;
  getGeneralPreferences?: () => GeneralUserPreferences;
  skillsManager?: SkillsManager;
  swarmEngine?: SwarmEngine;
}): Promise<{
  runMode: 'general_chat' | 'workspace';
  customInstructions?: string;
  systemPromptOverride?: string;
}> {
  const { context, kernelOptions, getGeneralPreferences, skillsManager, swarmEngine } = params;
  const { project, agent, params: sendParams } = context;

  const runMode =
    project.projectId === GENERAL_WORKSPACE_PROJECT_ID ? 'general_chat' : 'workspace';
  const customInstructions = getGeneralPreferences?.().customInstructions?.trim();
  const skillsAndMemorySection = await skillsManager
    ?.buildSystemContextSection(project.projectId)
    .catch(() => undefined);
  const swarmAddendum = swarmEngine?.getSwarmSystemPromptAddendum(
    project.projectId,
    agent.agentId,
    context.swarmMode
  );
  const isPlanSlash = /^\/plan(?:\s|$)/i.test(sendParams.prompt);
  const isLearnSlash = /^\/learn(?:\s|$)/i.test(sendParams.prompt);
  const slashModeAddendum = isPlanSlash
    ? [
        '## Plan Mode (/plan)',
        'Inspect relevant context read-only first, then call `update_plan` with concrete ordered steps (`status: "pending"`) and `awaitingApproval: true`.',
        'Present a concise plan summary and wait for user approval before mutating files.'
      ].join('\n')
    : isLearnSlash
      ? [
          '## Rule Distillation Mode (/learn)',
          'Distill the permanent engineering lesson, convention, or user preference from this conversation and persist it with `record_learned_rule` (`scope: "project"` for repository rules or `scope: "global"` for cross-project preferences), then confirm concisely.'
        ].join('\n')
      : undefined;

  const extraSystemSections = [skillsAndMemorySection, swarmAddendum, slashModeAddendum].filter(
    (section): section is string => Boolean(section && section.trim().length > 0)
  );
  const baseSystemPrompt =
    kernelOptions?.baseSystemPrompt ??
    (runMode === 'general_chat' ? GENERAL_CHAT_SYSTEM_PROMPT : DEFAULT_SYSTEM_PROMPT);
  const systemPromptOverride =
    extraSystemSections.length > 0
      ? `${baseSystemPrompt}\n\n${extraSystemSections.join('\n\n')}`
      : undefined;

  return {
    runMode,
    ...(customInstructions && customInstructions.length > 0 ? { customInstructions } : {}),
    ...(systemPromptOverride !== undefined ? { systemPromptOverride } : {})
  };
}
