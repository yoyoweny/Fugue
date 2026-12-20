import type { UserChoiceAnswer } from '@fugue/protocol';
import {
  matchesInteractionKey,
  resolveChoiceLabels,
  resolveInteractionScopedKey
} from '../helpers/interaction-and-utils';
import { omitRecordKey, ownRecordGet, withOwnRecordValue } from '../helpers/preferences-storage';
import type { ResolvedUserChoice } from '../workbench-types';
import type { WorkbenchStoreContext } from './context';

export async function resolveToolApproval(
  ctx: WorkbenchStoreContext,
  callIdOrScopedKey: string,
  approved: boolean,
  feedback?: string,
  rememberForSession?: boolean,
  allowDirectoryScope?: string
): Promise<void> {
  const state = ctx.getState();
  const approval = state.approvals.find(
    (a) => a.status === 'pending' && matchesInteractionKey(a, callIdOrScopedKey)
  );
  if (!approval || approval.status !== 'pending') {
    return;
  }
  const targetScopedKey = resolveInteractionScopedKey(approval);
  const trimmedFeedback = feedback?.trim();
  const trimmedDirScope = allowDirectoryScope?.trim();

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    await client.approveTool({
      projectId: approval.projectId,
      agentId: approval.agentId,
      runId: approval.runId,
      callId: approval.callId,
      approved,
      ...(trimmedFeedback ? { feedback: trimmedFeedback } : {}),
      ...(rememberForSession ? { rememberForSession: true } : {}),
      ...(trimmedDirScope ? { allowDirectoryScope: trimmedDirScope } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
  }

  ctx.setState((prev) => ({
    ...prev,
    approvals: prev.approvals.map((a) =>
      resolveInteractionScopedKey(a) === targetScopedKey
        ? {
            ...a,
            status: approved ? 'approved' : 'rejected',
            ...(trimmedFeedback ? { feedback: trimmedFeedback } : {}),
            ...(trimmedDirScope ? { allowDirectoryScope: trimmedDirScope } : {})
          }
        : a
    ),
    // Keep WORKING on both approval and rejection because NativeRuntimeKernel feeds the
    // decision + steering feedback back to the LLM and continues the turn loop.
    agents: prev.agents.map((ag) =>
      ag.agentId === approval.agentId ? { ...ag, lifecycleState: 'WORKING' } : ag
    ),
    agentActivityById: withOwnRecordValue(prev.agentActivityById, approval.agentId, {
      phase: 'connecting',
      startedAt: ownRecordGet(prev.agentActivityById, approval.agentId)?.startedAt ?? Date.now()
    }),
    tasks: prev.tasks.map((task) =>
      task.assigneeAgentId === approval.agentId && task.status === 'blocked'
        ? {
            ...task,
            status: approved ? 'in_progress' : 'blocked',
            deliverableSummary: approved
              ? 'Tool approval granted — running verification tests.'
              : `Rejected with steering feedback: ${trimmedFeedback || 'revise command'}`
          }
        : task
    ),
    statusBanner: approved
      ? `Approved ${approval.toolName} (${approval.callId}).`
      : `Rejected ${approval.toolName} with steering feedback.`
  }));
}

export async function submitUserChoice(
  ctx: WorkbenchStoreContext,
  agentId: string,
  callIdOrScopedKey: string,
  answer: UserChoiceAnswer
): Promise<void> {
  const state = ctx.getState();
  const pendingList = ownRecordGet(state.pendingChoicesByAgent, agentId) ?? [];
  const choice = pendingList.find((item) =>
    matchesInteractionKey(item, callIdOrScopedKey, { agentId })
  );
  if (!choice) {
    return;
  }
  const scopedKey = resolveInteractionScopedKey(choice);

  const selectedOptionIds = Array.isArray(answer.selectedOptionIds)
    ? answer.selectedOptionIds.filter((id): id is string => typeof id === 'string')
    : [];
  const customText =
    typeof answer.customText === 'string' && answer.customText.trim().length > 0
      ? answer.customText.trim()
      : undefined;
  const cancelled = Boolean(answer.cancelled);

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    await client.answerUserChoice({
      projectId: choice.projectId,
      agentId: choice.agentId,
      runId: choice.runId,
      callId: choice.callId,
      selectedOptionIds,
      ...(customText !== undefined ? { customText } : {}),
      ...(cancelled ? { cancelled: true } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
  }

  const resolved: ResolvedUserChoice = {
    callId: choice.callId,
    scopedKey,
    runId: choice.runId,
    projectId: choice.projectId,
    agentId: choice.agentId,
    question: choice.question,
    options: choice.options,
    selectedOptionIds,
    selectedLabels: resolveChoiceLabels(choice.options, selectedOptionIds),
    ...(customText !== undefined ? { customText } : {}),
    ...(cancelled ? { cancelled: true } : {}),
    resolvedAt: Date.now()
  };

  ctx.setState((prev) => {
    const remaining = (ownRecordGet(prev.pendingChoicesByAgent, agentId) ?? []).filter(
      (item) => resolveInteractionScopedKey(item) !== scopedKey
    );
    const nextPendingByAgent =
      remaining.length > 0
        ? withOwnRecordValue(prev.pendingChoicesByAgent, agentId, remaining)
        : omitRecordKey(prev.pendingChoicesByAgent, agentId);

    return {
      ...prev,
      pendingChoicesByAgent: nextPendingByAgent,
      resolvedChoicesByCallId: withOwnRecordValue(prev.resolvedChoicesByCallId, scopedKey, resolved),
      agents: prev.agents.map((ag) =>
        ag.agentId === agentId && ag.lifecycleState === 'AWAITING_APPROVAL'
          ? { ...ag, lifecycleState: 'WORKING' }
          : ag
      ),
      agentActivityById: withOwnRecordValue(prev.agentActivityById, agentId, {
        phase: 'connecting',
        startedAt: ownRecordGet(prev.agentActivityById, agentId)?.startedAt ?? Date.now()
      })
    };
  });
}
