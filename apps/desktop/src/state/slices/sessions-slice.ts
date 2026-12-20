import type { ExecutionMode, SessionCompactRpcResult } from '@fugue/protocol';
import { trackModeSwitched } from '../../services/desktop-diagnostics';
import {
  resolveInteractionScopedKey,
  sortInspectorTurnsDesc
} from '../helpers/interaction-and-utils';
import { omitRecordKey, ownRecordGet, setOwnRecordValue, withOwnRecordValue } from '../helpers/preferences-storage';
import {
  isRightPanelTabAllowedForStandalone,
  paneKindToLegacyRightPanelTab
} from '../workbench-tabs-state';
import type { WorkbenchStoreContext } from './context';
import { sendPrompt } from './sessions-prompt';
import { GENERAL_PROJECT_ID } from './types';

export {
  archiveAgent,
  createAgent,
  createNewChat,
  createProjectAgent,
  createStandaloneChat,
  deleteAgent,
  inspectDeleteAgentSafety,
  renameAgent,
  updateAgentConfig
} from './sessions-agents';
export {
  cancelNewChatDraft,
  setDraftAcpConfigOption,
  setDraftBranch,
  setDraftIsolationMode,
  setDraftModel,
  setDraftPermissionMode,
  setDraftProject,
  setDraftReasoningEffort,
  startNewChatDraft,
  submitDraftPrompt
} from './sessions-draft';
export { forkAgent, rewindToMessage } from './sessions-history-ops';
export { resolveToolApproval, submitUserChoice } from './sessions-interactions';
export { sendChatMessage, sendPrompt } from './sessions-prompt';
export { clearSideChat, sendSideChatPrompt } from './sessions-sidechat';

export function getAgentExecutionMode(
  ctx: WorkbenchStoreContext,
  agentId?: string
): ExecutionMode {
  const state = ctx.getState();
  const targetId = (agentId ?? state.activeAgentId).trim();
  if (!targetId) {
    return 'build';
  }
  return ownRecordGet(state.executionModeByAgent, targetId) ?? 'build';
}

export function setAgentExecutionMode(
  ctx: WorkbenchStoreContext,
  agentId: string,
  mode: ExecutionMode
): void {
  const cleanId = agentId.trim();
  if (!cleanId) {
    return;
  }
  const normalized: ExecutionMode = mode === 'plan' ? 'plan' : 'build';
  ctx.setState((prev) => {
    if (ownRecordGet(prev.executionModeByAgent, cleanId) === normalized) {
      return prev;
    }
    trackModeSwitched(normalized);
    return {
      ...prev,
      executionModeByAgent: withOwnRecordValue(prev.executionModeByAgent, cleanId, normalized)
    };
  });
}

export function selectAgent(ctx: WorkbenchStoreContext, agentId: string): void {
  const state = ctx.getState();
  const agent = state.agents.find((a) => a.agentId === agentId);
  if (!agent) {
    return;
  }
  const prevProjectId = state.activeProjectId;
  const latestTurn = sortInspectorTurnsDesc(
    state.inspectorTurns.filter((t) => t.agentId === agentId)
  )[0];
  const nextProjectId = agent.projectId === GENERAL_PROJECT_ID ? '' : agent.projectId;
  const isStandalone = agent.projectId === GENERAL_PROJECT_ID;

  ctx.setState((prev) => {
    const existingTabs = ownRecordGet(prev.workbenchTabsByAgent, agentId) ?? [];
    const activeDynamicTabId = ownRecordGet(prev.activeWorkbenchTabIdByAgent, agentId);
    const activeDynamicTab =
      existingTabs.find((t) => t.id === activeDynamicTabId) ?? existingTabs[0];

    let nextRightTab = activeDynamicTab
      ? paneKindToLegacyRightPanelTab(activeDynamicTab.kind, prev.rightPanelTab)
      : prev.rightPanelTab;
    if (
      isStandalone &&
      !isRightPanelTabAllowedForStandalone(nextRightTab, agentId, prev.previewUrlByAgent)
    ) {
      nextRightTab = 'side-chat';
    } else if (nextRightTab === 'swarm' && !ownRecordGet(prev.swarmSessionsByAgent, agentId)) {
      nextRightTab = isStandalone ? 'inspector' : 'diff';
    }
    return {
      ...prev,
      activeProjectId: nextProjectId,
      activeAgentId: agentId,
      newChatDraft: null,
      unreadAgentIds: prev.unreadAgentIds.filter((id) => id !== agentId),
      rightPanelTab: nextRightTab,
      selectedInspectorTurnId: latestTurn?.id
    };
  });

  if (!isStandalone) {
    void ctx.refreshWorkspaceDiff(agentId);
  }

  const client = ctx.getClient();
  if (client && ctx.getState().connectionMode === 'live') {
    void (async () => {
      if (agent.projectId !== GENERAL_PROJECT_ID && agent.projectId !== prevProjectId) {
        await ctx.refreshLiveProject(agent.projectId);
        if (ctx.isDisposed() || ctx.getClient() !== client) {
          return;
        }
      }
      await ctx.hydrateAgentHistory(agent.projectId, agentId);
      if (ctx.isDisposed() || ctx.getClient() !== client) {
        return;
      }
      void ctx.refreshSwarmSession(agentId).catch(() => undefined);
      if (ctx.getState().activeAgentId === agentId) {
        ctx.connectProjectStream(agent.projectId);
      }
    })();
  }
}

export async function retryFailedMessage(
  ctx: WorkbenchStoreContext,
  errorMessageId: string,
  prompt: string
): Promise<void> {
  const trimmed = prompt.trim();
  if (!trimmed) {
    return;
  }

  const state = ctx.getState();
  const activeAgent = state.agents.find((a) => a.agentId === state.activeAgentId);
  if (
    activeAgent &&
    (activeAgent.lifecycleState === 'WORKING' || activeAgent.lifecycleState === 'AWAITING_APPROVAL')
  ) {
    return;
  }

  ctx.setState((prev) => {
    const errorMsg = prev.messages.find((m) => m.id === errorMessageId);
    if (!errorMsg) {
      return prev;
    }
    const failedRunId = errorMsg.runId;
    const runHasAssistant =
      failedRunId !== undefined &&
      prev.messages.some(
        (m) => m.agentId === errorMsg.agentId && m.runId === failedRunId && m.role === 'assistant'
      );

    const nextMessages = prev.messages.filter((m) => {
      if (m.id === errorMessageId) {
        return false;
      }
      if (
        failedRunId !== undefined &&
        !runHasAssistant &&
        m.agentId === errorMsg.agentId &&
        m.runId === failedRunId &&
        m.role === 'user' &&
        m.text === trimmed
      ) {
        return false;
      }
      return true;
    });
    return { ...prev, messages: nextMessages };
  });

  await sendPrompt(ctx, trimmed);
}

export async function abortActiveRun(ctx: WorkbenchStoreContext, agentId: string): Promise<void> {
  const state = ctx.getState();
  const agent = state.agents.find((a) => a.agentId === agentId);
  if (!agent) {
    return;
  }

  for (const timer of ctx.demoStreamTimers) {
    clearTimeout(timer);
  }
  ctx.demoStreamTimers.clear();
  ctx.batcher.flushNow();

  ctx.setState((prev) => {
    const pendingForAgent = ownRecordGet(prev.pendingChoicesByAgent, agentId) ?? [];
    const nextResolved = { ...prev.resolvedChoicesByCallId };
    const now = Date.now();
    for (const pending of pendingForAgent) {
      const scopedKey = resolveInteractionScopedKey(pending);
      if (!ownRecordGet(nextResolved, scopedKey)) {
        setOwnRecordValue(nextResolved, scopedKey, {
          callId: pending.callId,
          scopedKey,
          runId: pending.runId,
          projectId: pending.projectId,
          agentId: pending.agentId,
          question: pending.question,
          options: pending.options,
          selectedOptionIds: [],
          selectedLabels: [],
          cancelled: true,
          resolvedAt: now
        });
      }
    }
    return {
      ...prev,
      agents: prev.agents.map((a) =>
        a.agentId === agentId ? { ...a, lifecycleState: 'WAITING' } : a
      ),
      agentActivityById: omitRecordKey(prev.agentActivityById, agentId),
      pendingChoicesByAgent: omitRecordKey(prev.pendingChoicesByAgent, agentId),
      resolvedChoicesByCallId: nextResolved,
      approvals: prev.approvals.map((a) =>
        a.agentId === agentId && a.status === 'pending'
          ? { ...a, status: 'rejected', feedback: 'Aborted by user.' }
          : a
      ),
      messages: prev.messages.map((m) =>
        m.agentId === agentId && (m.streaming || m.toolSteps?.some((s) => s.status === 'running'))
          ? {
              ...m,
              streaming: false,
              ...(m.toolSteps
                ? {
                    toolSteps: m.toolSteps.map((step) =>
                      step.status === 'running'
                        ? { ...step, status: 'failed' as const, ok: false, finishedAt: now }
                        : step
                    )
                  }
                : {})
            }
          : m
      )
    };
  });

  const client = ctx.getClient();
  if (ctx.getState().connectionMode === 'live' && client) {
    try {
      await client.abortSession({ projectId: agent.projectId, agentId });
    } catch {
      // Optimistic stop already restored UI responsiveness cleanly.
    }
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
    void ctx.hydrateAgentHistory(agent.projectId, agentId).catch(() => undefined);
  }
}

export async function approveAgentPlan(
  ctx: WorkbenchStoreContext,
  agentId: string
): Promise<void> {
  const cleanId = agentId.trim();
  if (!cleanId) {
    return;
  }
  ctx.setState((prev) => {
    const plan = ownRecordGet(prev.activePlanByAgent, cleanId);
    return {
      ...prev,
      executionModeByAgent: withOwnRecordValue(prev.executionModeByAgent, cleanId, 'build'),
      ...(plan
        ? {
            activePlanByAgent: withOwnRecordValue(prev.activePlanByAgent, cleanId, {
              ...plan,
              awaitingApproval: false
            })
          }
        : {})
    };
  });
  const approvalPrompt = ctx.preferChineseLocale()
    ? '同意上述执行方案，请按计划开始逐步实施。'
    : 'Approved the plan. Please proceed with executing the steps.';
  await sendPrompt(ctx, approvalPrompt, { agentId: cleanId, executionMode: 'build' });
}

export function dismissAgentPlan(ctx: WorkbenchStoreContext, agentId: string): void {
  const cleanId = agentId.trim();
  if (!cleanId) {
    return;
  }
  ctx.setState((prev) => ({
    ...prev,
    activePlanByAgent: omitRecordKey(prev.activePlanByAgent, cleanId)
  }));
}

export async function compactSession(
  ctx: WorkbenchStoreContext,
  agentId: string,
  focus?: string
): Promise<SessionCompactRpcResult | null> {
  const cleanAgentId = agentId.trim();
  const state = ctx.getState();
  const agent = state.agents.find((a) => a.agentId === cleanAgentId);
  if (!agent) {
    return null;
  }
  const cleanFocus = focus?.trim() || undefined;
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.compactSession({
      projectId: agent.projectId,
      agentId: cleanAgentId,
      ...(cleanFocus ? { focus: cleanFocus } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return res;
    }
    ctx.setState((prev) => ({
      ...prev,
      statusBanner: res.compacted
        ? ctx.preferChineseLocale()
          ? `上下文已压缩（${res.beforeTokens} → ${res.afterTokens} tokens）`
          : `Context compacted (${res.beforeTokens} → ${res.afterTokens} tokens)`
        : res.detail ||
          (ctx.preferChineseLocale() ? '当前上下文足够精简，无需压缩。' : 'Context is already compact.')
    }));
    return res;
  }
  return {
    ok: true,
    compacted: true,
    beforeTokens: 24_000,
    afterTokens: 6_400
  };
}
