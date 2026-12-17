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
  UserChoiceRequest
} from '@fugue/protocol';
import { ApprovalManager } from './approval-manager.js';
import { ChoiceManager } from './choice-manager.js';
import type {
  InteractionRegistryDeps,
  PendingApprovalEntry,
  PendingChoiceEntry
} from './types.js';

/**
 * Manages scoped `(projectId, agentId, runId, callId)` interactive tool approvals and
 * structured multiple-choice user questions across concurrent agent sessions (`QUAL-01`).
 */
export class InteractionRegistry {
  private readonly approvals: ApprovalManager;
  private readonly choices: ChoiceManager;

  constructor(deps: InteractionRegistryDeps) {
    this.approvals = new ApprovalManager(deps);
    this.choices = new ChoiceManager(deps);
  }

  closeAll(reason = 'Session host closed.'): void {
    this.approvals.closeAll(reason);
    this.choices.closeAll();
  }

  cancelForAgent(agentId: string): void {
    this.approvals.cancelForAgent(agentId);
    this.choices.cancelForAgent(agentId);
  }

  hasPendingHumanInteraction(agentIds: readonly string[]): boolean {
    if (agentIds.length === 0) {
      return false;
    }
    const idSet = new Set(agentIds);
    return (
      this.approvals.hasPendingForAgents(idSet) ||
      this.choices.hasPendingForAgents(idSet)
    );
  }

  listPendingApprovals(filter?: { projectId?: string; agentId?: string }): ApprovalRequest[] {
    return this.approvals.listPendingApprovals(filter);
  }

  listPendingChoices(filter?: { projectId?: string; agentId?: string }): UserChoiceRequest[] {
    return this.choices.listPendingChoices(filter);
  }

  ensurePendingApprovalEntry(req: ApprovalRequest, runSignal: AbortSignal): PendingApprovalEntry {
    return this.approvals.ensurePendingApprovalEntry(req, runSignal);
  }

  createApprovalHandler(runSignal: AbortSignal): ApprovalHandler {
    return this.approvals.createApprovalHandler(runSignal);
  }

  async requestStandaloneToolApproval(
    req: ApprovalRequest,
    runSignal: AbortSignal,
    groupId?: string
  ): Promise<ApprovalDecision> {
    return this.approvals.requestStandaloneToolApproval(req, runSignal, groupId);
  }

  async resolveToolApproval(
    params: SessionApproveToolRpcParams
  ): Promise<SessionApproveToolRpcResult> {
    return this.approvals.resolveToolApproval(params);
  }

  async supersedePendingApprovalsForAgent(
    projectId: string,
    agentId: string,
    feedback: string
  ): Promise<ApprovalRequest[]> {
    return this.approvals.supersedePendingApprovalsForAgent(projectId, agentId, feedback);
  }

  async cleanupPendingApprovalsForRun(
    projectId: string,
    agentId: string,
    runId: string,
    groupId?: string,
    alreadyEmittedCallIds?: ReadonlySet<string>
  ): Promise<void> {
    return this.approvals.cleanupPendingApprovalsForRun(
      projectId,
      agentId,
      runId,
      groupId,
      alreadyEmittedCallIds
    );
  }

  ensurePendingChoiceEntry(req: UserChoiceRequest, runSignal: AbortSignal): PendingChoiceEntry {
    return this.choices.ensurePendingChoiceEntry(req, runSignal);
  }

  createUserChoiceHandler(runSignal: AbortSignal): UserChoiceHandler {
    return this.choices.createUserChoiceHandler(runSignal);
  }

  async answerUserChoice(
    params: SessionAnswerChoiceRpcParams
  ): Promise<SessionAnswerChoiceRpcResult> {
    return this.choices.answerUserChoice(params);
  }

  async supersedePendingChoicesForAgent(
    projectId: string,
    agentId: string,
    customText: string
  ): Promise<UserChoiceRequest[]> {
    return this.choices.supersedePendingChoicesForAgent(projectId, agentId, customText);
  }

  async cleanupPendingChoicesForRun(
    projectId: string,
    agentId: string,
    runId: string,
    groupId?: string,
    alreadyEmittedCallIds?: ReadonlySet<string>
  ): Promise<void> {
    return this.choices.cleanupPendingChoicesForRun(
      projectId,
      agentId,
      runId,
      groupId,
      alreadyEmittedCallIds
    );
  }
}
