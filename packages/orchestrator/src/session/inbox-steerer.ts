import { randomUUID } from 'node:crypto';
import type {
  AgentInstanceSummary,
  CanonicalMessage,
  ChatFileAttachment,
  ChatImageAttachment,
  ExecutionMode,
  ProjectWorkspace,
  ReasoningEffortLevel,
  SessionSendRpcParams,
  SessionSendRpcResult,
  TraceRecorder
} from '@fugue/protocol';
import type { InteractionRegistry } from '../interaction-registry.js';
import {
  OrchestratorValidationError,
  type AgentWakeupEvent,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import {
  supersedePendingApprovalsForSteering,
  supersedePendingChoicesForSteering
} from './interaction-supersede.js';
import {
  buildUserContentBlocksForHost,
  extractDrainedInboxPayload,
  formatWakeupMessageText,
  mergePendingSteeringOptions
} from './message-helpers.js';
import { resolveReferencedPeerAgents, toReferencedPeerSnapshots } from './peer-context-injection.js';
import { assertAgentInProject } from './session-state.js';
import type {
  ActiveRunState,
  AgentRunSummary,
  AgentSessionState,
  LaunchRunParams
} from './types.js';

export interface InboxSteererDeps {
  readonly orchestrator: LocalWorkspaceOrchestrator;
  readonly interactions: InteractionRegistry;
  readonly trace: TraceRecorder;
  readonly nowFn: () => number;
  readonly autoStartOnWakeup: boolean;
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

export async function deliverSwarmInboxMessage(
  deps: InboxSteererDeps,
  projectId: string,
  agentId: string,
  messageText: string
): Promise<{ launched: boolean; queued: boolean; runId?: string }> {
  if (deps.isClosed()) {
    return { launched: false, queued: false };
  }
  const text = messageText.trim();
  if (!text) {
    return { launched: false, queued: false };
  }
  const { project, agent } = assertAgentInProject(deps.orchestrator, projectId, agentId);
  const session = deps.getOrCreateSession(agent.agentId);

  if (session.activeRun) {
    const nextTurnBase = session.messages.reduce(
      (maxTurn, msg) => (msg.turnIndex > maxTurn ? msg.turnIndex : maxTurn),
      0
    );
    session.inbox.push({
      id: `swarm_inbox_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      role: 'user',
      turnIndex: nextTurnBase + 1,
      blocks: [{ type: 'text', text }],
      createdAt: deps.nowFn()
    });
    session.pendingSwarmWakeup = true;
    return { launched: false, queued: true };
  }

  const run = deps.launchRun(project, agent, {
    projectId: project.projectId,
    agentId: agent.agentId,
    prompt: text,
    userMessageSource: 'wakeup'
  });
  void run.promise.catch((err) => {
    deps.onRunError?.(err, {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: run.runId
    });
  });
  return { launched: true, queued: false, runId: run.runId };
}

export async function sendSessionPrompt(
  deps: InboxSteererDeps,
  params: SessionSendRpcParams
): Promise<SessionSendRpcResult> {
  const { project, agent } = assertAgentInProject(
    deps.orchestrator,
    params.projectId,
    params.agentId
  );
  const prompt = params.prompt.trim();
  const hasAttachments = Boolean(params.attachments && params.attachments.length > 0);
  const hasFileAttachments = Boolean(params.fileAttachments && params.fileAttachments.length > 0);
  const hasReferencedPeers = Boolean(
    params.referencedPeerAgentIds && params.referencedPeerAgentIds.length > 0
  );
  if (!prompt && !hasAttachments && !hasFileAttachments && !hasReferencedPeers) {
    throw new OrchestratorValidationError('Session prompt must be non-empty.');
  }

  const session = deps.getOrCreateSession(agent.agentId);
  const supersedeDeps = {
    orchestrator: deps.orchestrator,
    interactions: deps.interactions,
    trace: deps.trace,
    nowFn: deps.nowFn
  };

  if (session.activeRun) {
    const activeRunId = session.activeRun.runId;
    const nextTurnBase = session.messages.reduce(
      (maxTurn, msg) => (msg.turnIndex > maxTurn ? msg.turnIndex : maxTurn),
      0
    );
    const userMessageId =
      params.clientMessageId?.trim() || `steer_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const now = deps.nowFn();
    const resolvedPeers = toReferencedPeerSnapshots(
      resolveReferencedPeerAgents({
        orchestrator: deps.orchestrator,
        projectId: project.projectId,
        callerAgentId: agent.agentId,
        prompt,
        ...(params.referencedPeerAgentIds !== undefined
          ? { referencedPeerAgentIds: params.referencedPeerAgentIds }
          : {})
      }),
      deps.orchestrator
    );

    session.inbox.push({
      id: userMessageId,
      role: 'user',
      turnIndex: nextTurnBase + 1,
      blocks: buildUserContentBlocksForHost(prompt, params.attachments, params.fileAttachments),
      createdAt: now,
      ...(resolvedPeers.length > 0 ? { referencedPeers: resolvedPeers } : {})
    });
    session.pendingSteeringFollowup = true;
    session.pendingSteeringOptions = mergePendingSteeringOptions({
      prev: session.pendingSteeringOptions,
      incoming: params,
      resolvedPeers,
      userMessageId,
      inboxCount: session.inbox.length
    });

    const memberships = deps.orchestrator.store.listActiveMembershipsForAgent(agent.agentId);
    const groupId = memberships[0]?.group.groupId;
    const userEvent = deps.orchestrator.recordEvent({
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: activeRunId,
      ...(groupId !== undefined ? { groupId } : {}),
      timestamp: now,
      payload: {
        type: 'message.user',
        messageId: userMessageId,
        turn: nextTurnBase + 1,
        text: prompt,
        source: 'user',
        ...(hasAttachments ? { attachments: params.attachments!.map((a) => ({ ...a })) } : {}),
        ...(hasFileAttachments
          ? { fileAttachments: params.fileAttachments!.map((f) => ({ ...f })) }
          : {}),
        ...(resolvedPeers.length > 0 ? { referencedPeers: resolvedPeers } : {})
      }
    });
    await deps.trace.appendEvent(userEvent).catch(() => {});

    await supersedePendingApprovalsForSteering(supersedeDeps, {
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt,
      activeRunId
    });
    await supersedePendingChoicesForSteering(supersedeDeps, {
      projectId: project.projectId,
      agentId: agent.agentId,
      prompt,
      activeRunId
    });

    return {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: activeRunId,
      accepted: true,
      queued: true
    };
  }

  await supersedePendingApprovalsForSteering(supersedeDeps, {
    projectId: project.projectId,
    agentId: agent.agentId,
    prompt
  });
  await supersedePendingChoicesForSteering(supersedeDeps, {
    projectId: project.projectId,
    agentId: agent.agentId,
    prompt
  });

  const run = deps.launchRun(project, agent, {
    ...params,
    prompt,
    userMessageSource: 'user'
  });

  void run.promise.catch((err) => {
    deps.onRunError?.(err, {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: run.runId
    });
  });

  return {
    projectId: project.projectId,
    agentId: agent.agentId,
    runId: run.runId,
    accepted: true
  };
}

export async function runSessionAgent(
  deps: InboxSteererDeps,
  params: SessionSendRpcParams
): Promise<AgentRunSummary> {
  const { project, agent } = assertAgentInProject(
    deps.orchestrator,
    params.projectId,
    params.agentId
  );
  const prompt = params.prompt.trim();
  const hasAttachments = Boolean(params.attachments && params.attachments.length > 0);
  const hasFileAttachments = Boolean(params.fileAttachments && params.fileAttachments.length > 0);
  const hasReferencedPeers = Boolean(
    params.referencedPeerAgentIds && params.referencedPeerAgentIds.length > 0
  );
  if (!prompt && !hasAttachments && !hasFileAttachments && !hasReferencedPeers) {
    throw new OrchestratorValidationError('Session prompt must be non-empty.');
  }

  const session = deps.getOrCreateSession(agent.agentId);
  if (session.activeRun) {
    throw new OrchestratorValidationError(
      `Agent "${agent.agentId}" already has an active run (${session.activeRun.runId}).`
    );
  }

  const supersedeDeps = {
    orchestrator: deps.orchestrator,
    interactions: deps.interactions,
    trace: deps.trace,
    nowFn: deps.nowFn
  };
  await supersedePendingApprovalsForSteering(supersedeDeps, {
    projectId: project.projectId,
    agentId: agent.agentId,
    prompt
  });
  await supersedePendingChoicesForSteering(supersedeDeps, {
    projectId: project.projectId,
    agentId: agent.agentId,
    prompt
  });

  const run = deps.launchRun(project, agent, {
    ...params,
    prompt,
    userMessageSource: 'user'
  });
  return run.promise;
}

export function handleOrchestratorWakeup(deps: InboxSteererDeps, event: AgentWakeupEvent): void {
  if (deps.isClosed()) {
    return;
  }

  const agent = deps.orchestrator.store.getAgent(event.targetAgentId);
  if (!agent || agent.projectId !== event.projectId) {
    return;
  }

  const session = deps.getOrCreateSession(agent.agentId);
  const nextTurnBase = session.messages.reduce(
    (maxTurn, msg) => (msg.turnIndex > maxTurn ? msg.turnIndex : maxTurn),
    0
  );

  const inboxMessage: CanonicalMessage = {
    id: `inbox_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    role: 'user',
    turnIndex: nextTurnBase + 1,
    blocks: [{ type: 'text', text: formatWakeupMessageText(event) }],
    createdAt: event.timestamp
  };

  session.inbox.push(inboxMessage);

  if (!deps.autoStartOnWakeup || session.activeRun || agent.lifecycleState !== 'WAITING') {
    return;
  }

  const project = deps.orchestrator.store.getProject(agent.projectId);
  if (!project) {
    return;
  }

  triggerQueuedWakeupRun(deps, project, agent, session);
}

export function prePersistPendingSteeredInbox(params: {
  orchestrator: LocalWorkspaceOrchestrator;
  projectId: string;
  agentId: string;
  runId: string;
  modelId: string;
  session: AgentSessionState;
}): boolean {
  const { orchestrator, projectId, agentId, runId, modelId, session } = params;
  if (!session.pendingSteeringFollowup || session.inbox.length === 0) {
    return false;
  }
  try {
    orchestrator.store.appendOrUpdateAgentMessages({
      projectId,
      agentId,
      startIndex: session.messages.length,
      messages: session.inbox,
      runId,
      modelId
    });
  } catch {
    // Best-effort pre-persistence so hydrateAgentHistory never drops queued steering
  }
  return true;
}

export function triggerQueuedWakeupRun(
  deps: Pick<InboxSteererDeps, 'isClosed' | 'launchRun' | 'onRunError'>,
  project: ProjectWorkspace,
  agent: AgentInstanceSummary,
  session: AgentSessionState,
  options?: {
    userMessageSource?: 'user' | 'wakeup';
    clientMessageId?: string;
    reasoningEffort?: ReasoningEffortLevel;
    permissionMode?: SessionSendRpcParams['permissionMode'];
    executionMode?: ExecutionMode;
    swarmMode?: boolean;
    attachments?: readonly ChatImageAttachment[];
    fileAttachments?: readonly ChatFileAttachment[];
    referencedPeerAgentIds?: readonly string[];
    suppressUserMessageEvent?: boolean;
  }
): void {
  if (session.activeRun || session.inbox.length === 0 || deps.isClosed()) {
    return;
  }

  const drained = session.inbox.splice(0, session.inbox.length);
  const { combinedPrompt, attachments: effectiveImages, fileAttachments: effectiveFiles, referencedPeerAgentIds: effectivePeerIds } =
    extractDrainedInboxPayload(drained, options);
  if (
    !combinedPrompt &&
    effectiveImages.length === 0 &&
    effectiveFiles.length === 0 &&
    effectivePeerIds.length === 0
  ) {
    return;
  }

  const clientMessageId =
    options?.clientMessageId ??
    (options?.userMessageSource === 'user' && drained.length === 1 ? drained[0]?.id : undefined);

  const run = deps.launchRun(project, agent, {
    projectId: project.projectId,
    agentId: agent.agentId,
    prompt: combinedPrompt,
    userMessageSource: options?.userMessageSource ?? 'wakeup',
    ...(options?.suppressUserMessageEvent ? { suppressUserMessageEvent: true } : {}),
    ...(clientMessageId !== undefined ? { clientMessageId } : {}),
    ...(effectiveImages.length > 0 ? { attachments: effectiveImages } : {}),
    ...(effectiveFiles.length > 0 ? { fileAttachments: effectiveFiles } : {}),
    ...(effectivePeerIds.length > 0 ? { referencedPeerAgentIds: effectivePeerIds } : {}),
    ...(options?.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
    ...(options?.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
    ...(options?.executionMode !== undefined ? { executionMode: options.executionMode } : {}),
    ...(options?.swarmMode !== undefined ? { swarmMode: options.swarmMode } : {})
  });

  void run.promise.catch((err) => {
    deps.onRunError?.(err, {
      projectId: project.projectId,
      agentId: agent.agentId,
      runId: run.runId
    });
  });
}
