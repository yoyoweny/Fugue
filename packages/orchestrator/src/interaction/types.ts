import type { ApprovalDecision, ApprovalRequest } from '@fugue/core';
import type { TraceRecorder, UserChoiceAnswer, UserChoiceRequest } from '@fugue/protocol';
import type { LocalWorkspaceOrchestrator } from '../orchestrator.js';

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
