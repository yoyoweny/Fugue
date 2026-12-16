import type {
  ApprovalDecision,
  ApprovalHandler,
  ApprovalRequest,
  UserChoiceHandler
} from '@fugue/core';
import type {
  SessionAnswerChoiceRpcParams,
  SessionAnswerChoiceRpcResult,
  SessionApproveToolRpcParams,
  SessionApproveToolRpcResult,
  TraceRecorder,
  UserChoiceAnswer,
  UserChoiceRequest
} from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from './orchestrator.js';

export interface PendingApprovalEntry {
  readonly key: string;
  readonly request: ApprovalRequest;
  readonly promise: Promise<ApprovalDecision>;
  readonly resolve: (decision: ApprovalDecision) => void;
  settled: boolean;
  cleanupAbort?: () => void;
}

export interface PendingChoiceEntry {
  readonly key: string;
  readonly request: UserChoiceRequest;
  readonly promise: Promise<UserChoiceAnswer>;
  readonly resolve: (answer: UserChoiceAnswer) => void;
  settled: boolean;
  cleanupAbort?: () => void;
}

export function makeInteractionKey(
  projectId: string,
  agentId: string,
  runId: string,
  callId: string
): string {
  return `${projectId}\0${agentId}\0${runId}\0${callId}`;
}

export interface InteractionRegistryDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly trace: TraceRecorder;
  readonly now: () => number;
}

/**
 * Manages scoped `(projectId, agentId, runId, callId)` interactive tool approvals and
 * structured multiple-choice user questions across concurrent agent sessions (`QUAL-01`).
 */
export class InteractionRegistry {
  private readonly orchestrator: LocalWorkspaceOrchestrator;
  private readonly trace: TraceRecorder;
  private readonly nowFn: () => number;
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>();
  private readonly pendingChoices = new Map<string, PendingChoiceEntry>();

  constructor(deps: InteractionRegistryDeps) {
    this.orchestrator = deps.orchestrator;
    this.trace = deps.trace;
    this.nowFn = deps.now;
  }

  closeAll(reason = 'Session host closed.'): void {
    for (const entry of this.pendingApprovals.values()) {
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        entry.resolve({ approved: false, feedback: reason });
      }
    }
    this.pendingApprovals.clear();

    for (const entry of this.pendingChoices.values()) {
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        entry.resolve({ selectedOptionIds: [], cancelled: true });
      }
    }
    this.pendingChoices.clear();
  }

  cancelForAgent(agentId: string): void {
    for (const [key, entry] of this.pendingApprovals.entries()) {
      if (entry.request.agentId !== agentId) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        entry.resolve({ approved: false, feedback: 'Agent deleted.' });
      }
      this.pendingApprovals.delete(key);
    }

    for (const [key, entry] of this.pendingChoices.entries()) {
      if (entry.request.agentId !== agentId) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        entry.resolve({ selectedOptionIds: [], cancelled: true });
      }
      this.pendingChoices.delete(key);
    }
  }

  hasPendingHumanInteraction(agentIds: readonly string[]): boolean {
    if (agentIds.length === 0) {
      return false;
    }
    const idSet = new Set(agentIds);
    for (const entry of this.pendingApprovals.values()) {
      if (!entry.settled && idSet.has(entry.request.agentId)) {
        return true;
      }
    }
    for (const entry of this.pendingChoices.values()) {
      if (!entry.settled && idSet.has(entry.request.agentId)) {
        return true;
      }
    }
    return false;
  }

  listPendingApprovals(filter?: { projectId?: string; agentId?: string }): ApprovalRequest[] {
    const out: ApprovalRequest[] = [];
    for (const entry of this.pendingApprovals.values()) {
      if (entry.settled) {
        continue;
      }
      if (filter?.projectId !== undefined && entry.request.projectId !== filter.projectId) {
        continue;
      }
      if (filter?.agentId !== undefined && entry.request.agentId !== filter.agentId) {
        continue;
      }
      out.push(entry.request);
    }
    return out;
  }

  listPendingChoices(filter?: { projectId?: string; agentId?: string }): UserChoiceRequest[] {
    const out: UserChoiceRequest[] = [];
    for (const entry of this.pendingChoices.values()) {
      if (entry.settled) {
        continue;
      }
      if (filter?.projectId !== undefined && entry.request.projectId !== filter.projectId) {
        continue;
      }
      if (filter?.agentId !== undefined && entry.request.agentId !== filter.agentId) {
        continue;
      }
      out.push({
        ...entry.request,
        options: entry.request.options.map((opt) => ({ ...opt }))
      });
    }
    return out;
  }

  ensurePendingApprovalEntry(req: ApprovalRequest, runSignal: AbortSignal): PendingApprovalEntry {
    const key = makeInteractionKey(req.projectId, req.agentId, req.runId, req.callId);
    const existing = this.pendingApprovals.get(key);
    if (existing) {
      return existing;
    }

    let resolveFn!: (decision: ApprovalDecision) => void;
    const promise = new Promise<ApprovalDecision>((resolve) => {
      resolveFn = resolve;
    });

    const entry: PendingApprovalEntry = {
      key,
      request: req,
      promise,
      resolve: resolveFn,
      settled: false
    };

    const onAbort = (): void => {
      if (entry.settled) {
        return;
      }
      entry.settled = true;
      entry.cleanupAbort?.();
      this.pendingApprovals.delete(key);
      entry.resolve({ approved: false, feedback: 'Run aborted while awaiting tool approval.' });
    };

    if (runSignal.aborted) {
      onAbort();
      return entry;
    }

    runSignal.addEventListener('abort', onAbort, { once: true });
    entry.cleanupAbort = () => {
      runSignal.removeEventListener('abort', onAbort);
    };

    this.pendingApprovals.set(key, entry);
    return entry;
  }

  createApprovalHandler(runSignal: AbortSignal): ApprovalHandler {
    return async (req: ApprovalRequest): Promise<ApprovalDecision> => {
      const entry = this.ensurePendingApprovalEntry(req, runSignal);
      if (!entry.settled) {
        await this.orchestrator.updateAgentLifecycleState(req.agentId, 'AWAITING_APPROVAL');
      }
      return entry.promise;
    };
  }

  /**
   * Emits a full `tool.approval_required` -> user decision -> `tool.approval_resolved` cycle
   * for Layer-2 policy gates (such as cross-project peer access grants) executed inside tools.
   */
  async requestStandaloneToolApproval(
    req: ApprovalRequest,
    runSignal: AbortSignal,
    groupId?: string
  ): Promise<ApprovalDecision> {
    const entry = this.ensurePendingApprovalEntry(req, runSignal);
    await this.orchestrator.updateAgentLifecycleState(req.agentId, 'AWAITING_APPROVAL');
    const reqEvent = this.orchestrator.recordEvent({
      projectId: req.projectId,
      agentId: req.agentId,
      runId: req.runId,
      ...(groupId !== undefined ? { groupId } : {}),
      timestamp: this.nowFn(),
      payload: {
        type: 'tool.approval_required',
        callId: req.callId,
        toolName: req.toolName,
        args: { ...req.args }
      }
    });
    await this.trace.appendEvent(reqEvent).catch(() => {});

    const decision = await entry.promise;

    try {
      const resEvent = this.orchestrator.recordEvent({
        projectId: req.projectId,
        agentId: req.agentId,
        runId: req.runId,
        ...(groupId !== undefined ? { groupId } : {}),
        timestamp: this.nowFn(),
        payload: {
          type: 'tool.approval_resolved',
          callId: req.callId,
          toolName: req.toolName,
          approved: decision.approved,
          ...(decision.feedback !== undefined ? { feedback: decision.feedback } : {})
        }
      });
      await this.trace.appendEvent(resEvent).catch(() => {});
      if (!runSignal.aborted) {
        await this.orchestrator.updateAgentLifecycleState(req.agentId, 'WORKING');
      }
    } catch {
      // Ignore post-abort or deleted-agent event emission errors.
    }

    return decision;
  }

  async resolveToolApproval(
    params: SessionApproveToolRpcParams
  ): Promise<SessionApproveToolRpcResult> {
    const key = makeInteractionKey(params.projectId, params.agentId, params.runId, params.callId);
    const entry = this.pendingApprovals.get(key);
    if (!entry || entry.settled) {
      return {
        ok: false,
        callId: params.callId,
        approved: params.approved
      };
    }

    entry.settled = true;
    entry.cleanupAbort?.();
    this.pendingApprovals.delete(key);

    await this.orchestrator.updateAgentLifecycleState(params.agentId, 'WORKING');

    const decision: ApprovalDecision = {
      approved: params.approved,
      ...(params.feedback !== undefined ? { feedback: params.feedback } : {}),
      ...(params.rememberForSession ? { rememberForSession: true } : {})
    };
    entry.resolve(decision);

    return {
      ok: true,
      callId: params.callId,
      approved: params.approved
    };
  }

  /**
   * v0.6.1: Declines and removes all unsettled in-memory pending tool approvals for
   * `(projectId, agentId)` when the user submits a new live steering prompt in the composer.
   */
  async supersedePendingApprovalsForAgent(
    projectId: string,
    agentId: string,
    feedback: string
  ): Promise<ApprovalRequest[]> {
    const superseded: ApprovalRequest[] = [];
    for (const [key, entry] of this.pendingApprovals.entries()) {
      if (entry.request.projectId !== projectId || entry.request.agentId !== agentId) {
        continue;
      }
      this.pendingApprovals.delete(key);
      if (entry.settled) {
        continue;
      }
      entry.settled = true;
      entry.cleanupAbort?.();
      superseded.push(entry.request);
      entry.resolve({ approved: false, feedback });
    }
    if (superseded.length > 0) {
      await this.orchestrator.updateAgentLifecycleState(agentId, 'WORKING').catch(() => {});
    }
    return superseded;
  }

  async cleanupPendingApprovalsForRun(
    projectId: string,
    agentId: string,
    runId: string,
    groupId?: string,
    alreadyEmittedCallIds?: ReadonlySet<string>
  ): Promise<void> {
    const prefix = `${projectId}\0${agentId}\0${runId}\0`;
    for (const [key, entry] of this.pendingApprovals.entries()) {
      if (!key.startsWith(prefix)) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        const feedback = 'Run ended before tool approval completed.';
        entry.resolve({ approved: false, feedback });
        if (!alreadyEmittedCallIds?.has(entry.request.callId)) {
          try {
            const resolvedEvent = this.orchestrator.recordEvent({
              projectId,
              agentId,
              runId,
              ...(groupId !== undefined ? { groupId } : {}),
              timestamp: this.nowFn(),
              payload: {
                type: 'tool.approval_resolved',
                callId: entry.request.callId,
                toolName: entry.request.toolName,
                approved: false,
                feedback
              }
            });
            await this.trace.appendEvent(resolvedEvent).catch(() => {});
          } catch {
            // Best-effort broadcast if project/agent was concurrently deleted.
          }
        }
      }
      this.pendingApprovals.delete(key);
    }
  }

  ensurePendingChoiceEntry(req: UserChoiceRequest, runSignal: AbortSignal): PendingChoiceEntry {
    const key = makeInteractionKey(req.projectId, req.agentId, req.runId, req.callId);
    const existing = this.pendingChoices.get(key);
    if (existing) {
      return existing;
    }

    let resolveFn!: (answer: UserChoiceAnswer) => void;
    const promise = new Promise<UserChoiceAnswer>((resolve) => {
      resolveFn = resolve;
    });

    const entry: PendingChoiceEntry = {
      key,
      request: req,
      promise,
      resolve: resolveFn,
      settled: false
    };

    const onAbort = (): void => {
      if (entry.settled) {
        return;
      }
      entry.settled = true;
      entry.cleanupAbort?.();
      this.pendingChoices.delete(key);
      entry.resolve({ selectedOptionIds: [], cancelled: true });
    };

    if (runSignal.aborted) {
      onAbort();
      return entry;
    }

    runSignal.addEventListener('abort', onAbort, { once: true });
    entry.cleanupAbort = () => {
      runSignal.removeEventListener('abort', onAbort);
    };

    this.pendingChoices.set(key, entry);
    return entry;
  }

  createUserChoiceHandler(runSignal: AbortSignal): UserChoiceHandler {
    return async (req: UserChoiceRequest): Promise<UserChoiceAnswer> => {
      const entry = this.ensurePendingChoiceEntry(req, runSignal);
      if (!entry.settled) {
        await this.orchestrator.updateAgentLifecycleState(req.agentId, 'AWAITING_APPROVAL');
      }
      return entry.promise;
    };
  }

  async answerUserChoice(
    params: SessionAnswerChoiceRpcParams
  ): Promise<SessionAnswerChoiceRpcResult> {
    const key = makeInteractionKey(params.projectId, params.agentId, params.runId, params.callId);
    const entry = this.pendingChoices.get(key);
    if (!entry || entry.settled) {
      return {
        ok: false,
        callId: params.callId,
        ...(params.cancelled ? { cancelled: true } : {})
      };
    }

    entry.settled = true;
    entry.cleanupAbort?.();
    this.pendingChoices.delete(key);

    await this.orchestrator.updateAgentLifecycleState(params.agentId, 'WORKING');

    const answer: UserChoiceAnswer = {
      selectedOptionIds: [...params.selectedOptionIds],
      ...(params.customText !== undefined ? { customText: params.customText } : {}),
      ...(params.cancelled !== undefined ? { cancelled: params.cancelled } : {})
    };
    entry.resolve(answer);

    return {
      ok: true,
      callId: params.callId,
      ...(params.cancelled ? { cancelled: true } : {})
    };
  }

  /**
   * v0.6.3: Resolves and removes all unsettled in-memory pending user choices for
   * `(projectId, agentId)` with `{ selectedOptionIds: [], customText }` when the user
   * submits a direct prompt in the main composer (`session.send`), allowing the waiting
   * `ask_user_choice` call to continue immediately without deadlock.
   */
  async supersedePendingChoicesForAgent(
    projectId: string,
    agentId: string,
    customText: string
  ): Promise<UserChoiceRequest[]> {
    const superseded: UserChoiceRequest[] = [];
    for (const [key, entry] of this.pendingChoices.entries()) {
      if (entry.request.projectId !== projectId || entry.request.agentId !== agentId) {
        continue;
      }
      this.pendingChoices.delete(key);
      if (entry.settled) {
        continue;
      }
      entry.settled = true;
      entry.cleanupAbort?.();
      superseded.push(entry.request);
      entry.resolve({
        selectedOptionIds: [],
        ...(customText.length > 0 ? { customText } : {})
      });
    }
    if (superseded.length > 0) {
      await this.orchestrator.updateAgentLifecycleState(agentId, 'WORKING').catch(() => {});
    }
    return superseded;
  }

  async cleanupPendingChoicesForRun(
    projectId: string,
    agentId: string,
    runId: string,
    groupId?: string,
    alreadyEmittedCallIds?: ReadonlySet<string>
  ): Promise<void> {
    const prefix = `${projectId}\0${agentId}\0${runId}\0`;
    for (const [key, entry] of this.pendingChoices.entries()) {
      if (!key.startsWith(prefix)) {
        continue;
      }
      if (!entry.settled) {
        entry.settled = true;
        entry.cleanupAbort?.();
        entry.resolve({ selectedOptionIds: [], cancelled: true });
        if (!alreadyEmittedCallIds?.has(entry.request.callId)) {
          try {
            const resolvedEvent = this.orchestrator.recordEvent({
              projectId,
              agentId,
              runId,
              ...(groupId !== undefined ? { groupId } : {}),
              timestamp: this.nowFn(),
              payload: {
                type: 'interaction.choice_resolved',
                callId: entry.request.callId,
                selectedOptionIds: [],
                cancelled: true
              }
            });
            await this.trace.appendEvent(resolvedEvent).catch(() => {});
          } catch {
            // Best-effort broadcast if project/agent was concurrently deleted.
          }
        }
      }
      this.pendingChoices.delete(key);
    }
  }
}
