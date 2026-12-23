import type {
  AgentEventPayload,
  EventEnvelope,
  PersistedPendingApproval,
  SessionGetHistoryRpcResult,
  SessionSearchMessagesRpcParams,
  SessionSearchMessagesRpcResult,
  UserChoiceRequest
} from '@fugue/protocol';
import type { LiveAcpHandleOverlay } from '../store/history-builder.js';
import {
  CrossProjectIsolationError,
  OrchestratorNotFoundError,
  type OrchestratorServiceDeps
} from './types.js';

export function redactKeyFragments(text: string): string {
  return text
    .replace(/\b(?:sk-[A-Za-z0-9*_.-]{8,}|AIza[A-Za-z0-9*_.-]{12,})\b/g, '[REDACTED_KEY]')
    .replace(/(Bearer\s+)[A-Za-z0-9*_.-]{8,}/gi, '$1[REDACTED_KEY]');
}

export function scrubEventPayload<T extends AgentEventPayload>(payload: T): T {
  if (payload.type === 'run.finished' && typeof payload.error === 'string') {
    const scrubbed = redactKeyFragments(payload.error);
    if (scrubbed !== payload.error) {
      return { ...payload, error: scrubbed };
    }
  }
  return payload;
}

export function recordOrchestratorEvent<T extends AgentEventPayload>(
  deps: OrchestratorServiceDeps,
  params: {
    projectId: string;
    agentId: string;
    groupId?: string;
    runId: string;
    payload: T;
    timestamp?: number;
  }
): EventEnvelope<T> {
  const project = deps.store.getProject(params.projectId);
  if (!project) {
    throw new OrchestratorNotFoundError(`Project not found: ${params.projectId}`);
  }
  const scrubbed = scrubEventPayload(params.payload);
  const timestamp = params.timestamp ?? deps.nowFn();
  const envelope =
    scrubbed.type === 'message.delta'
      ? (deps.store.recordEphemeralDeltaEvent({
          ...params,
          payload: scrubbed,
          timestamp
        }) as EventEnvelope<T>)
      : deps.store.appendEvent({
          ...params,
          payload: scrubbed,
          timestamp
        });
  deps.emitEvent(envelope);
  return envelope;
}

export function getOrchestratorAgentHistory(
  deps: Pick<OrchestratorServiceDeps, 'store'>,
  projectId: string,
  agentId: string,
  options?: {
    limit?: number;
    beforeMessageId?: string;
    livePendingApprovals?: readonly PersistedPendingApproval[];
    livePendingChoices?: readonly UserChoiceRequest[];
    liveAcpHandle?: LiveAcpHandleOverlay;
  }
): SessionGetHistoryRpcResult {
  const project = deps.store.getProject(projectId);
  if (!project) {
    throw new OrchestratorNotFoundError(`Project not found: ${projectId}`);
  }
  const agent = deps.store.getAgent(agentId);
  if (!agent) {
    throw new OrchestratorNotFoundError(`Agent not found: ${agentId}`);
  }
  if (agent.projectId !== project.projectId) {
    throw new CrossProjectIsolationError(
      `Cross-project isolation violation: agent "${agentId}" belongs to project "${agent.projectId}", not "${project.projectId}".`
    );
  }
  return deps.store.getAgentHistory(projectId, agentId, options);
}

export function searchOrchestratorMessages(
  deps: Pick<OrchestratorServiceDeps, 'store'>,
  params: SessionSearchMessagesRpcParams
): SessionSearchMessagesRpcResult {
  if (params.projectId !== undefined && params.projectId.trim().length > 0) {
    const project = deps.store.getProject(params.projectId.trim());
    if (!project) {
      throw new OrchestratorNotFoundError(`Project not found: ${params.projectId}`);
    }
  }
  return deps.store.searchMessages(params);
}

export function listOrchestratorEventsSince(
  deps: Pick<OrchestratorServiceDeps, 'store'>,
  projectId: string,
  lastSeenSeq: number,
  limit?: number
): EventEnvelope[] {
  const project = deps.store.getProject(projectId);
  if (!project) {
    throw new OrchestratorNotFoundError(`Project not found: ${projectId}`);
  }
  return deps.store.listEventsSince(projectId, lastSeenSeq, limit);
}

export function getOrchestratorLatestEventSeq(
  deps: Pick<OrchestratorServiceDeps, 'store'>,
  projectId: string
): number {
  return deps.store.getLatestEventSeq(projectId);
}
