import {
  normalizeDirectoryScopeRule,
  type ApprovalDecision,
  type ApprovalHandler,
  type ApprovalRequest
} from '@fugue/core';
import type {
  AgentInstanceSummary,
  ProjectWorkspace,
  SessionAnswerChoiceRpcParams,
  SessionAnswerChoiceRpcResult,
  SessionApproveToolRpcParams,
  SessionApproveToolRpcResult,
  TraceRecorder
} from '@fugue/protocol';
import { buildToolPermissionRuleKeys } from '@fugue/tools';
import { makeInteractionKey, type InteractionRegistry } from '../interaction-registry.js';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';
import { AUTO_RESUME_PROMPT_PREFIX } from '../store.js';
import {
  assertAgentInProject,
  persistAgentSessionAllowRules,
  resolveEffectiveWorkspaceRoot
} from './session-state.js';
import type { ActiveRunState, AgentSessionState, LaunchRunParams } from './types.js';

export interface InteractionBridgeDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly interactions: InteractionRegistry;
  readonly pendingDirectoryScopes: Map<string, string>;
  readonly trace: TraceRecorder;
  readonly nowFn: () => number;
  readonly isClosed: () => boolean;
  readonly getOrCreateSession: (agentId: string) => AgentSessionState;
  readonly launchRun: (
    project: ProjectWorkspace,
    agent: AgentInstanceSummary,
    params: LaunchRunParams
  ) => ActiveRunState;
  readonly onRunError?: (
    err: unknown,
    context: { projectId: string; agentId: string; runId: string }
  ) => void;
}

export function applySessionApprovalGrants(params: {
  session: AgentSessionState;
  toolName: string;
  args: Record<string, unknown>;
  rememberForSession?: boolean;
  allowDirectoryScope?: string;
  workspaceRoot: string;
}): boolean {
  let changed = false;

  if (params.rememberForSession) {
    for (const ruleKey of buildToolPermissionRuleKeys(params.toolName, params.args)) {
      if (!params.session.sessionAllowRules.has(ruleKey)) {
        params.session.sessionAllowRules.add(ruleKey);
        changed = true;
      }
    }
  }

  const trimmedScope = params.allowDirectoryScope?.trim();
  if (trimmedScope && trimmedScope.length > 0) {
    const normalizedRule = normalizeDirectoryScopeRule(trimmedScope, params.workspaceRoot);
    if (normalizedRule !== undefined && !params.session.sessionAllowRules.has(normalizedRule)) {
      params.session.sessionAllowRules.add(normalizedRule);
      changed = true;
    }
  }

  return changed;
}

/**
 * Wraps `InteractionRegistry.createApprovalHandler` to preserve `allowDirectoryScope`
 * end-to-end on the live `ApprovalDecision` and persist session rules to SQLite immediately.
 */
export function createSessionApprovalHandler(
  deps: Pick<
    InteractionBridgeDeps,
    'orchestrator' | 'interactions' | 'pendingDirectoryScopes' | 'getOrCreateSession'
  > & { readonly preRegisteredApprovals?: Map<string, Promise<ApprovalDecision>> },
  runSignal: AbortSignal,
  effectiveWorkspaceRoot: string
): ApprovalHandler {
  const rawHandler = deps.interactions.createApprovalHandler(runSignal);
  return async (req: ApprovalRequest): Promise<ApprovalDecision> => {
    const key = makeInteractionKey(req.projectId, req.agentId, req.runId, req.callId);
    const preRegistered = deps.preRegisteredApprovals?.get(key);
    if (preRegistered !== undefined) {
      deps.preRegisteredApprovals?.delete(key);
    }
    const decision = await (preRegistered ?? rawHandler(req));
    const grantedScope = deps.pendingDirectoryScopes.get(key);
    deps.pendingDirectoryScopes.delete(key);

    const mergedDecision: ApprovalDecision =
      decision.approved && grantedScope !== undefined && decision.allowDirectoryScope === undefined
        ? { ...decision, allowDirectoryScope: grantedScope }
        : decision;

    if (
      mergedDecision.approved &&
      (mergedDecision.rememberForSession || mergedDecision.allowDirectoryScope !== undefined)
    ) {
      const activeSession = deps.getOrCreateSession(req.agentId);
      const changed = applySessionApprovalGrants({
        session: activeSession,
        toolName: req.toolName,
        args: req.args,
        rememberForSession: mergedDecision.rememberForSession,
        allowDirectoryScope: mergedDecision.allowDirectoryScope,
        workspaceRoot: effectiveWorkspaceRoot
      });
      if (changed) {
        persistAgentSessionAllowRules(deps.orchestrator, req.agentId, activeSession);
      }
    }

    return mergedDecision;
  };
}

export async function resolveSessionToolApproval(
  deps: InteractionBridgeDeps,
  params: SessionApproveToolRpcParams
): Promise<SessionApproveToolRpcResult> {
  const { project, agent } = assertAgentInProject(
    deps.orchestrator,
    params.projectId,
    params.agentId
  );
  const effectiveWorkspaceRoot = resolveEffectiveWorkspaceRoot(project, agent);
  const trimmedScope = params.allowDirectoryScope?.trim();
  const interactionKey = makeInteractionKey(
    params.projectId,
    params.agentId,
    params.runId,
    params.callId
  );

  const pendingLive = deps.interactions
    .listPendingApprovals({ projectId: params.projectId, agentId: params.agentId })
    .find((item) => item.callId === params.callId && item.runId === params.runId);

  if (params.approved && trimmedScope && trimmedScope.length > 0 && pendingLive) {
    deps.pendingDirectoryScopes.set(interactionKey, trimmedScope);
  }

  const liveRes = await deps.interactions.resolveToolApproval(params);
  if (liveRes.ok) {
    if (params.approved && (params.rememberForSession || (trimmedScope && trimmedScope.length > 0))) {
      const session = deps.getOrCreateSession(agent.agentId);
      const changed = applySessionApprovalGrants({
        session,
        toolName: pendingLive?.toolName ?? '',
        args: pendingLive?.args ?? {},
        rememberForSession: Boolean(params.rememberForSession && pendingLive),
        allowDirectoryScope: trimmedScope,
        workspaceRoot: effectiveWorkspaceRoot
      });
      if (changed) {
        persistAgentSessionAllowRules(deps.orchestrator, agent.agentId, session);
      }
    }
    return liveRes;
  }

  deps.pendingDirectoryScopes.delete(interactionKey);

  // v0.6.0: Handle persisted pre-restart approval in SQLite when no in-memory waiter exists.
  const persisted =
    deps.orchestrator.store.findUnresolvedApprovalEvent(
      params.projectId,
      params.agentId,
      params.callId,
      params.runId
    ) ??
    deps.orchestrator.store.findUnresolvedApprovalEvent(
      params.projectId,
      params.agentId,
      params.callId
    );
  if (!persisted) {
    return liveRes;
  }

  const resolvedEvent = deps.orchestrator.recordEvent({
    projectId: params.projectId,
    agentId: params.agentId,
    runId: persisted.runId,
    ...(persisted.groupId !== undefined ? { groupId: persisted.groupId } : {}),
    timestamp: deps.nowFn(),
    payload: {
      type: 'tool.approval_resolved',
      callId: persisted.callId,
      toolName: persisted.toolName,
      approved: params.approved,
      ...(params.feedback !== undefined ? { feedback: params.feedback } : {})
    }
  });
  await deps.trace.appendEvent(resolvedEvent).catch(() => {});

  const session = deps.getOrCreateSession(agent.agentId);
  if (params.approved && (params.rememberForSession || (trimmedScope && trimmedScope.length > 0))) {
    const changed = applySessionApprovalGrants({
      session,
      toolName: persisted.toolName,
      args: persisted.args,
      rememberForSession: params.rememberForSession,
      allowDirectoryScope: trimmedScope,
      workspaceRoot: effectiveWorkspaceRoot
    });
    if (changed) {
      persistAgentSessionAllowRules(deps.orchestrator, agent.agentId, session);
    }
  }

  if (params.approved && !deps.isClosed() && !session.activeRun) {
    const argsPreview = JSON.stringify(persisted.args).slice(0, 600);
    const feedbackNote = params.feedback ? ` User note: "${params.feedback}".` : '';
    const continuationPrompt = `${AUTO_RESUME_PROMPT_PREFIX} The user approved your pre-restart pending tool call "${persisted.toolName}" (args: ${argsPreview}).${feedbackNote} Re-execute "${persisted.toolName}" if still needed and continue the task seamlessly.`;
    const run = deps.launchRun(project, agent, {
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: continuationPrompt,
      userMessageSource: 'system',
      suppressUserMessageEvent: true
    });
    void run.promise.catch((err) => {
      deps.onRunError?.(err, {
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: run.runId
      });
    });
  } else if (!params.approved && !session.activeRun) {
    await deps.orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING').catch(() => {});
  }

  return {
    ok: true,
    callId: params.callId,
    approved: params.approved
  };
}

export async function answerSessionUserChoice(
  deps: InteractionBridgeDeps,
  params: SessionAnswerChoiceRpcParams
): Promise<SessionAnswerChoiceRpcResult> {
  const { project, agent } = assertAgentInProject(
    deps.orchestrator,
    params.projectId,
    params.agentId
  );
  const liveRes = await deps.interactions.answerUserChoice(params);
  if (liveRes.ok) {
    return liveRes;
  }

  // v0.6.0: Handle persisted pre-restart user choice in SQLite when no in-memory waiter exists.
  const persisted =
    deps.orchestrator.store.findUnresolvedChoiceEvent(
      params.projectId,
      params.agentId,
      params.callId,
      params.runId
    ) ??
    deps.orchestrator.store.findUnresolvedChoiceEvent(
      params.projectId,
      params.agentId,
      params.callId
    );
  if (!persisted) {
    return liveRes;
  }

  const resolvedEvent = deps.orchestrator.recordEvent({
    projectId: params.projectId,
    agentId: params.agentId,
    runId: persisted.runId,
    ...(persisted.groupId !== undefined ? { groupId: persisted.groupId } : {}),
    timestamp: deps.nowFn(),
    payload: {
      type: 'interaction.choice_resolved',
      callId: persisted.callId,
      selectedOptionIds: [...params.selectedOptionIds],
      ...(params.customText !== undefined ? { customText: params.customText } : {}),
      ...(params.cancelled !== undefined ? { cancelled: params.cancelled } : {})
    }
  });
  await deps.trace.appendEvent(resolvedEvent).catch(() => {});

  const session = deps.getOrCreateSession(agent.agentId);
  if (!params.cancelled && !deps.isClosed() && !session.activeRun) {
    const selectedLabels = params.selectedOptionIds.map(
      (id) => persisted.options.find((opt) => opt.id === id)?.label ?? id
    );
    const choiceSummary = [
      ...(selectedLabels.length > 0 ? [selectedLabels.join(', ')] : []),
      ...(params.customText?.trim() ? [params.customText.trim()] : [])
    ].join(' — ');
    const continuationPrompt = `${AUTO_RESUME_PROMPT_PREFIX} The user answered your question "${persisted.question}" with: "${choiceSummary || 'Confirmed'}". Continue the task seamlessly using this decision.`;
    const run = deps.launchRun(project, agent, {
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt: continuationPrompt,
      userMessageSource: 'system',
      suppressUserMessageEvent: true
    });
    void run.promise.catch((err) => {
      deps.onRunError?.(err, {
        projectId: project.projectId,
        agentId: agent.agentId,
        runId: run.runId
      });
    });
  } else if (!session.activeRun) {
    await deps.orchestrator.updateAgentLifecycleState(agent.agentId, 'WAITING').catch(() => {});
  }

  return {
    ok: true,
    callId: params.callId,
    ...(params.cancelled ? { cancelled: true } : {})
  };
}
