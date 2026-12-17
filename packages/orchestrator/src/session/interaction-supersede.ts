import type { TraceRecorder } from '@fugue/protocol';
import type { InteractionRegistry } from '../interaction-registry.js';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';

export interface InteractionSupersedeDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly interactions: InteractionRegistry;
  readonly trace: TraceRecorder;
  readonly nowFn: () => number;
}

export async function supersedePendingApprovalsForSteering(
  deps: InteractionSupersedeDeps,
  params: {
    projectId: string;
    agentId: string;
    prompt: string;
    activeRunId?: string;
  }
): Promise<void> {
  const summaryPrompt = params.prompt.length > 0 ? params.prompt : '[attachment]';
  const feedback = `Superseded by new user instruction: ${summaryPrompt}`;

  const livePending = deps.interactions.listPendingApprovals({
    projectId: params.projectId,
    agentId: params.agentId
  });
  let liveSupersededCallIds = new Set<string>();
  if (livePending.length > 0) {
    const pendingIds = new Set(livePending.map((req) => req.callId));
    let checkDone!: () => void;
    const allRecordedPromise = new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        unsub();
        clearTimeout(timer);
        resolve();
      };
      const unsub = deps.orchestrator.onEvent((ev) => {
        if (
          ev.projectId === params.projectId &&
          ev.agentId === params.agentId &&
          ev.payload.type === 'tool.approval_resolved' &&
          pendingIds.has(ev.payload.callId)
        ) {
          pendingIds.delete(ev.payload.callId);
          if (pendingIds.size === 0) {
            finish();
          }
        }
      });
      const timer = setTimeout(finish, 100);
      timer.unref?.();
      checkDone = () => {
        if (pendingIds.size === 0) {
          finish();
        }
      };
    });

    const superseded = await deps.interactions.supersedePendingApprovalsForAgent(
      params.projectId,
      params.agentId,
      feedback
    );
    liveSupersededCallIds = new Set(superseded.map((req) => req.callId));
    if (superseded.length === 0) {
      checkDone();
    }
    await allRecordedPromise;
  }

  const unresolvedPersisted = deps.orchestrator.store.listUnresolvedApprovalEvents(
    params.projectId,
    params.agentId
  );
  for (const item of unresolvedPersisted) {
    if (
      params.activeRunId !== undefined &&
      item.runId === params.activeRunId &&
      liveSupersededCallIds.has(item.callId)
    ) {
      const stillUnresolved = deps.orchestrator.store.findUnresolvedApprovalEvent(
        params.projectId,
        params.agentId,
        item.callId,
        item.runId
      );
      if (!stillUnresolved) {
        continue;
      }
    }
    const resolvedEvent = deps.orchestrator.recordEvent({
      projectId: params.projectId,
      agentId: params.agentId,
      runId: item.runId,
      ...(item.groupId !== undefined ? { groupId: item.groupId } : {}),
      timestamp: deps.nowFn(),
      payload: {
        type: 'tool.approval_resolved',
        callId: item.callId,
        toolName: item.toolName,
        approved: false,
        feedback
      }
    });
    await deps.trace.appendEvent(resolvedEvent).catch(() => {});
  }
}

export async function supersedePendingChoicesForSteering(
  deps: InteractionSupersedeDeps,
  params: {
    projectId: string;
    agentId: string;
    prompt: string;
    activeRunId?: string;
  }
): Promise<void> {
  const customText = params.prompt.length > 0 ? params.prompt : '[See attached user message]';

  const livePending = deps.interactions.listPendingChoices({
    projectId: params.projectId,
    agentId: params.agentId
  });
  let liveSupersededCallIds = new Set<string>();
  if (livePending.length > 0) {
    const pendingIds = new Set(livePending.map((req) => req.callId));
    let checkDone!: () => void;
    const allRecordedPromise = new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        unsub();
        clearTimeout(timer);
        resolve();
      };
      const unsub = deps.orchestrator.onEvent((ev) => {
        if (
          ev.projectId === params.projectId &&
          ev.agentId === params.agentId &&
          ev.payload.type === 'interaction.choice_resolved' &&
          pendingIds.has(ev.payload.callId)
        ) {
          pendingIds.delete(ev.payload.callId);
          if (pendingIds.size === 0) {
            finish();
          }
        }
      });
      const timer = setTimeout(finish, 100);
      timer.unref?.();
      checkDone = () => {
        if (pendingIds.size === 0) {
          finish();
        }
      };
    });

    const superseded = await deps.interactions.supersedePendingChoicesForAgent(
      params.projectId,
      params.agentId,
      customText
    );
    liveSupersededCallIds = new Set(superseded.map((req) => req.callId));
    if (superseded.length === 0) {
      checkDone();
    }
    await allRecordedPromise;
  }

  const unresolvedPersisted = deps.orchestrator.store.listUnresolvedChoiceEvents(
    params.projectId,
    params.agentId
  );
  for (const item of unresolvedPersisted) {
    if (
      params.activeRunId !== undefined &&
      item.runId === params.activeRunId &&
      liveSupersededCallIds.has(item.callId)
    ) {
      const stillUnresolved = deps.orchestrator.store.findUnresolvedChoiceEvent(
        params.projectId,
        params.agentId,
        item.callId,
        item.runId
      );
      if (!stillUnresolved) {
        continue;
      }
    }
    const resolvedEvent = deps.orchestrator.recordEvent({
      projectId: params.projectId,
      agentId: params.agentId,
      runId: item.runId,
      ...(item.groupId !== undefined ? { groupId: item.groupId } : {}),
      timestamp: deps.nowFn(),
      payload: {
        type: 'interaction.choice_resolved',
        callId: item.callId,
        selectedOptionIds: [],
        customText
      }
    });
    await deps.trace.appendEvent(resolvedEvent).catch(() => {});
  }
}
